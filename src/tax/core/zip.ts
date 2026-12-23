export function zip<A, B>(left: readonly A[], right: readonly B[]): [A, B][] {
  if (left.length !== right.length) throw new RangeError("Cannot pair lists of different lengths.");
  return left.map((value, index) => {
    const other = right[index];
    if (other === undefined) throw new RangeError("Cannot pair a missing value.");
    return [value, other];
  });
}
