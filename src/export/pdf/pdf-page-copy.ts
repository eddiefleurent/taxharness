import {
  drawObject,
  PDFArray,
  PDFCheckBox,
  PDFContentStream,
  PDFDict,
  type PDFDocument,
  type PDFField,
  PDFHexString,
  PDFName,
  type PDFObject,
  type PDFObjectCopier,
  PDFPage,
  PDFPageLeaf,
  PDFRadioGroup,
  PDFRef,
  PDFStream,
  PDFString,
  PDFTextField,
  type PDFWidgetAnnotation,
  popGraphicsState,
  pushGraphicsState,
  translate,
} from "pdf-lib";

interface CachedBasePage {
  attributes: Array<[PDFName, PDFObject]>;
  baseContentRefs: PDFRef[];
  baseResources: PDFDict | undefined;
  baseXObjects: PDFDict | undefined;
}

export interface TargetFlattenedCache {
  copier: PDFObjectCopier;
  basePages: Map<number, CachedBasePage>;
}

const SKIP_BASE_PAGE_KEYS = new Set(["Parent", "Annots", "Contents", "Resources"]);

export function restoreDictEntry(dict: PDFDict, key: PDFName, value: PDFObject | undefined): void {
  if (value === undefined) dict.delete(key);
  else dict.set(key, value);
}

function encodePdfFieldName(value: string): PDFString | PDFHexString {
  if (/[^\x20-\x7e]/.test(value)) return PDFHexString.fromText(value);
  return PDFString.of(value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)"));
}

function findRootFieldRefsForPage(page: ReturnType<PDFDocument["getPage"]>, context: PDFDocument["context"]): PDFRef[] {
  const annots = page.node.Annots();
  if (!annots) return [];
  const roots: PDFRef[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i);
    if (!(ref instanceof PDFRef)) continue;
    let curRef: PDFRef = ref;
    let dict = context.lookup(ref);
    if (!(dict instanceof PDFDict) || dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Widget")) continue;
    while (dict instanceof PDFDict && dict.has(PDFName.of("Parent"))) {
      const parent = dict.get(PDFName.of("Parent"));
      if (!(parent instanceof PDFRef)) break;
      curRef = parent;
      dict = context.lookup(parent);
    }
    roots.push(curRef);
  }
  return roots;
}

export function prefixRootAcroFields(doc: PDFDocument, prefix: string): Array<[PDFDict, PDFObject | undefined]> {
  const saved: Array<[PDFDict, PDFObject | undefined]> = [];
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acro instanceof PDFDict)) return saved;
  const fields = acro.lookup(PDFName.of("Fields"));
  if (!(fields instanceof PDFArray)) return saved;

  for (let i = 0; i < fields.size(); i++) {
    const root = doc.context.lookup(fields.get(i));
    if (!(root instanceof PDFDict)) continue;
    saved.push([root, root.get(PDFName.of("T"))]);
    const existing = root.lookup(PDFName.of("T"));
    const baseName = existing instanceof PDFString || existing instanceof PDFHexString ? existing.decodeText() : `topmostSubform[${i}]`;
    root.set(PDFName.of("T"), encodePdfFieldName(`${prefix}.${baseName}`));
  }
  return saved;
}

function resolveWidgetAppearanceRef(field: PDFField, widget: PDFWidgetAnnotation): PDFRef | undefined {
  const normal = widget.getNormalAppearance();
  if (normal instanceof PDFDict && (field instanceof PDFCheckBox || field instanceof PDFRadioGroup)) {
    const state = widget.getAppearanceState() ?? field.acroField.getValue();
    if (!state || state === PDFName.of("Off")) return undefined;
    const ref = normal.get(state);
    return ref instanceof PDFRef ? ref : undefined;
  }
  if (field instanceof PDFTextField && !field.acroField.getValue()) return undefined;
  return normal instanceof PDFRef ? normal : undefined;
}

function getCachedBasePage(source: PDFDocument, target: PDFDocument, cache: TargetFlattenedCache, pageIndex: number): CachedBasePage {
  const existing = cache.basePages.get(pageIndex);
  if (existing) return existing;
  const srcPage = source.getPage(pageIndex);
  const attributes: Array<[PDFName, PDFObject]> = [];
  const seenKeys = new Set<string>();
  for (const [key, value] of srcPage.node.entries()) {
    const name = key.decodeText();
    if (SKIP_BASE_PAGE_KEYS.has(name)) continue;
    seenKeys.add(name);
    attributes.push([key, cache.copier.copy(value)]);
  }
  for (const inheritable of PDFPageLeaf.InheritableEntries) {
    if (inheritable === "Resources" || seenKeys.has(inheritable)) continue;
    const key = PDFName.of(inheritable);
    const val = srcPage.node.getInheritableAttribute(key);
    if (val) attributes.push([key, cache.copier.copy(val)]);
  }

  const baseContentRefs: PDFRef[] = [];
  const rawContents = srcPage.node.get(PDFName.of("Contents"));
  if (rawContents) {
    const copied = cache.copier.copy(rawContents);
    if (copied instanceof PDFRef) {
      baseContentRefs.push(copied);
    } else if (copied instanceof PDFArray) {
      for (let i = 0; i < copied.size(); i++) {
        const item = copied.get(i);
        if (item instanceof PDFRef) baseContentRefs.push(item);
        else if (item instanceof PDFStream) baseContentRefs.push(target.context.register(item));
      }
    } else if (copied instanceof PDFStream) {
      baseContentRefs.push(target.context.register(copied));
    }
  }

  const rawResources = srcPage.node.getInheritableAttribute(PDFName.of("Resources"));
  const copiedResources = rawResources ? cache.copier.copy(rawResources) : undefined;
  const resolvedResources = copiedResources instanceof PDFRef ? target.context.lookup(copiedResources) : copiedResources;
  const baseResources = resolvedResources instanceof PDFDict ? resolvedResources : undefined;
  const rawXObjects = baseResources?.get(PDFName.of("XObject"));
  const resolvedXObjects = rawXObjects instanceof PDFRef ? target.context.lookup(rawXObjects) : rawXObjects;
  const baseXObjects = resolvedXObjects instanceof PDFDict ? resolvedXObjects : undefined;

  const cached: CachedBasePage = { attributes, baseContentRefs, baseResources, baseXObjects };
  cache.basePages.set(pageIndex, cached);
  return cached;
}

export function appendFlattenedPagesWithSharedResources(
  source: PDFDocument,
  target: PDFDocument,
  cache: TargetFlattenedCache,
  pageIndices: readonly number[],
  touchedFields: ReadonlySet<PDFField>,
  widgetDictPageIndex: ReadonlyMap<PDFDict, number>,
): void {
  const widgetsByPage = new Map<number, Array<{ field: PDFField; widget: PDFWidgetAnnotation }>>();
  for (const field of touchedFields) {
    for (const widget of field.acroField.getWidgets()) {
      const pageIdx = widgetDictPageIndex.get(widget.dict);
      if (pageIdx === undefined) continue;
      let list = widgetsByPage.get(pageIdx);
      if (!list) {
        list = [];
        widgetsByPage.set(pageIdx, list);
      }
      list.push({ field, widget });
    }
  }

  for (const pageIndex of pageIndices) {
    const base = getCachedBasePage(source, target, cache, pageIndex);
    const pageLeaf = PDFPageLeaf.withContextAndParent(target.context, PDFRef.of(-1));
    for (const [key, value] of base.attributes) {
      pageLeaf.set(key, value);
    }

    const pageResources = target.context.obj({});
    if (base.baseResources) {
      for (const [key, value] of base.baseResources.entries()) {
        if (key !== PDFName.of("XObject")) pageResources.set(key, value);
      }
    }
    const pageXObjects = target.context.obj({});
    if (base.baseXObjects) {
      for (const [key, value] of base.baseXObjects.entries()) {
        pageXObjects.set(key, value);
      }
    }

    const overlayOps = [];
    const pageWidgets = widgetsByPage.get(pageIndex) ?? [];
    let widgetCounter = 0;
    for (const { field, widget } of pageWidgets) {
      const appearanceRef = resolveWidgetAppearanceRef(field, widget);
      if (!appearanceRef) continue;
      const copiedRef = cache.copier.copy(appearanceRef);
      let keyName = PDFName.of(`FlatWidget_${widgetCounter++}`);
      while (pageXObjects.has(keyName)) {
        keyName = PDFName.of(`FlatWidget_${widgetCounter++}`);
      }
      pageXObjects.set(keyName, copiedRef);
      const rect = widget.getRectangle();
      overlayOps.push(pushGraphicsState(), translate(rect.x, rect.y), drawObject(keyName), popGraphicsState());
    }

    if (pageXObjects.entries().length > 0) {
      pageResources.set(PDFName.of("XObject"), pageXObjects);
    }
    pageLeaf.set(PDFName.of("Resources"), pageResources);

    if (overlayOps.length > 0) {
      const overlayStream = PDFContentStream.of(target.context.obj({}), overlayOps);
      const overlayRef = target.context.register(overlayStream);
      pageLeaf.set(PDFName.of("Contents"), target.context.obj([...base.baseContentRefs, overlayRef]));
    } else if (base.baseContentRefs.length === 1 && base.baseContentRefs[0]) {
      pageLeaf.set(PDFName.of("Contents"), base.baseContentRefs[0]);
    } else if (base.baseContentRefs.length > 1) {
      pageLeaf.set(PDFName.of("Contents"), target.context.obj([...base.baseContentRefs]));
    }

    const pageRef = target.context.register(pageLeaf);
    target.addPage(PDFPage.of(pageLeaf, pageRef, target));
  }
}

export async function appendCopiedPagesWithAcroForm(
  target: PDFDocument,
  source: PDFDocument,
  pageIndices: readonly number[],
  flatten: boolean,
): Promise<void> {
  const copiedPages = await target.copyPages(source, [...pageIndices]);
  let targetAcroFields = (() => {
    const existing = target.catalog.lookup(PDFName.of("AcroForm"));
    if (existing instanceof PDFDict) {
      const arr = existing.lookup(PDFName.of("Fields"));
      if (arr instanceof PDFArray) return arr;
    }
    return undefined;
  })();

  if (!flatten && !targetAcroFields) {
    targetAcroFields = target.context.obj([]);
    const acroDict = target.context.obj({ Fields: targetAcroFields, NeedAppearances: true });
    target.catalog.set(PDFName.of("AcroForm"), acroDict);
  }

  const seenRoots = new Set<PDFRef>();
  for (const page of copiedPages) {
    target.addPage(page);
    if (!flatten && targetAcroFields) {
      for (const rootRef of findRootFieldRefsForPage(page, target.context)) {
        if (!seenRoots.has(rootRef)) {
          seenRoots.add(rootRef);
          targetAcroFields.push(rootRef);
        }
      }
    }
  }
}
