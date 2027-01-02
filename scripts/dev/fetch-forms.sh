#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BUN_BIN="$(command -v bun 2>/dev/null || echo "${HOME}/.bun/bin/bun")"
YEARS_PATH="${ROOT_DIR}/src/export/acroform-years.ts"
MANIFEST_CLI="${ROOT_DIR}/scripts/dev/form-manifest.ts"

USER_AGENT="TaxHarness/0.1 (+https://github.com/eddiefleurent/taxharness)"
if [ "${FORCE:-0}" = "1" ]; then FORCE=1; else FORCE=0; fi
REQUESTED_YEAR="all"
REQUESTED_STATE="all"
USAGE="Usage: $0 [--force] [--year YYYY|all] [--state all|none|STATE[,STATE...]]"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --force)
      FORCE=1
      shift
      ;;
    --year)
      if [ "$#" -lt 2 ]; then
        echo "${USAGE}" >&2
        exit 2
      fi
      REQUESTED_YEAR="$2"
      shift 2
      ;;
    --year=*)
      REQUESTED_YEAR="${1#*=}"
      shift
      ;;
    --state)
      if [ "$#" -lt 2 ]; then
        echo "${USAGE}" >&2
        exit 2
      fi
      REQUESTED_STATE="$2"
      shift 2
      ;;
    --state=*)
      REQUESTED_STATE="${1#*=}"
      shift
      ;;
    *)
      echo "${USAGE}" >&2
      exit 2
      ;;
  esac
done

REQUESTED_STATE="$(printf '%s' "${REQUESTED_STATE}" | tr -d '[:space:]')"
REQUESTED_STATE_LOWER="$(printf '%s' "${REQUESTED_STATE}" | tr '[:upper:]' '[:lower:]')"
if [ "${REQUESTED_STATE_LOWER}" = "all" ] || [ "${REQUESTED_STATE_LOWER}" = "none" ]; then
  REQUESTED_STATE="${REQUESTED_STATE_LOWER}"
elif [[ "${REQUESTED_STATE}" =~ ^[A-Za-z]{2}(,[A-Za-z]{2})*$ ]]; then
  REQUESTED_STATE="$(printf '%s' "${REQUESTED_STATE}" | tr '[:lower:]' '[:upper:]')"
else
  echo "${USAGE}" >&2
  exit 2
fi

TARGET_YEARS=()
if [ "${REQUESTED_YEAR}" = "all" ]; then
  years_output="$("${BUN_BIN}" "${MANIFEST_CLI}" --years 2>/dev/null || true)"
  if [ -z "${years_output}" ]; then
    years_output="$("${BUN_BIN}" -e 'const m = await import(process.argv[1]); console.log(m.SUPPORTED_ACROFORM_YEARS.join("\n"));' "${YEARS_PATH}")"
  fi
  while IFS= read -r year_line; do
    [ -n "${year_line}" ] && TARGET_YEARS+=("${year_line}")
  done <<< "${years_output}"
elif [[ "${REQUESTED_YEAR}" =~ ^[0-9]{4}$ ]]; then
  TARGET_YEARS=("${REQUESTED_YEAR}")
else
  echo "${USAGE}" >&2
  exit 2
fi

if [ "${#TARGET_YEARS[@]}" -eq 0 ] || [ -z "${TARGET_YEARS[0]}" ]; then
  echo "Error: could not resolve TAX_YEAR from ${YEARS_PATH}" >&2
  exit 1
fi

is_valid_pdf() {
  local file="$1"
  [ -s "${file}" ] && head -c 5 "${file}" | grep -q "%PDF-"
}

pdf_has_year() {
  local file="$1"
  local expected_year="$2"
  if command -v pdfinfo >/dev/null 2>&1; then
    local info
    info="$(pdfinfo "${file}" 2>/dev/null || true)"
    if printf '%s\n' "${info}" | grep -Eq "^Title:.*[12][0-9]{3}"; then
      printf '%s\n' "${info}" | grep -Eq "^Title:.*${expected_year}"
      return $?
    fi
    if printf '%s\n' "${info}" | grep -Eq "^(Subject|Keywords):.*${expected_year}"; then
      return 0
    fi
  fi
  if command -v pdftotext >/dev/null 2>&1; then
    pdftotext -l 1 "${file}" - 2>/dev/null | grep -q "${expected_year}"
    return $?
  fi
  LC_ALL=C grep -aq "${expected_year}" "${file}"
}

pdf_has_tax_year() {
  pdf_has_year "$1" "${TAX_YEAR}"
}

try_download() {
  local url="$1"
  local dest="$2"
  local name="$3"
  local expected_year="${4:-${TAX_YEAR}}"
  rm -f "${dest}.tmp"
  if ! curl -fsSL --retry 2 --retry-max-time 20 -A "${USER_AGENT}" "${url}" -o "${dest}.tmp"; then
    rm -f "${dest}.tmp"
    return 1
  fi
  if ! head -c 5 "${dest}.tmp" | grep -q "%PDF-"; then
    echo "Warning: ${url} did not return a PDF" >&2
    rm -f "${dest}.tmp"
    return 1
  fi
  if ! pdf_has_year "${dest}.tmp" "${expected_year}"; then
    echo "Warning: ${url} is not a tax year ${expected_year} revision" >&2
    rm -f "${dest}.tmp"
    return 1
  fi
  if ! bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${name}" "${dest}.tmp" "${CHECKSUMS}"; then
    echo "Warning: checksum mismatch for ${name} downloaded from ${url}" >&2
    rm -f "${dest}.tmp"
    return 1
  fi
  mv "${dest}.tmp" "${dest}"
}

cached_form_matches() {
  local name="$1"
  local dest="$2"
  if [ "${FORCE}" -ne 0 ] || [ ! -e "${dest}" ]; then
    return 1
  fi
  if bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${name}" "${dest}" "${CHECKSUMS}"; then
    return 0
  fi
  if [ "${REPAIR_CACHED_FORMS:-0}" = "1" ]; then
    echo "Refreshing ${name} (restored cache does not match the checksum pin)" >&2
    return 1
  fi
  echo "Error: cached ${name} failed its checksum; re-fetch with FORCE=1: FORCE=1 bash scripts/dev/fetch-forms.sh" >&2
  exit 1
}

fetch_irs_form() {
  local name="$1"
  local required="${2:-required}"
  local dest="${OUT_DIR}/${name}"
  if cached_form_matches "${name}" "${dest}" && is_valid_pdf "${dest}" && pdf_has_tax_year "${dest}"; then
    echo "Skipping ${name} (cached valid ${TAX_YEAR} PDF at ${dest})"
    return 0
  fi
  local prior_url="https://www.irs.gov/pub/irs-prior/${name%.pdf}--${TAX_YEAR}.pdf"
  local current_url="https://www.irs.gov/pub/irs-pdf/${name}"
  echo "Downloading ${prior_url} -> ${dest}"
  if try_download "${prior_url}" "${dest}" "${name}"; then
    return 0
  fi
  echo "Falling back to ${current_url} -> ${dest}"
  if try_download "${current_url}" "${dest}" "${name}"; then
    return 0
  fi
  if [ "${required}" = "optional" ]; then
    echo "Notice: ${name} (${TAX_YEAR}) is not available on irs.gov; its manual-completion step stays active." >&2
    UNAVAILABLE_FORMS+=("${name}")
    return 0
  fi
  echo "Error: could not download a ${TAX_YEAR} revision of ${name}" >&2
  exit 1
}

fetch_next_year_irs_form() {
  local name="$1"
  local required="${2:-required}"
  local expected_year="$((TAX_YEAR + 1))"
  local dest="${OUT_DIR}/${name}"
  if [ "${required}" != "optional" ] && is_valid_pdf "${dest}" && pdf_has_year "${dest}" "${expected_year}" && cached_form_matches "${name}" "${dest}"; then
    echo "Skipping ${name} (cached valid ${expected_year} PDF at ${dest})"
    return 0
  fi
  local prior_url="https://www.irs.gov/pub/irs-prior/${name%.pdf}--${expected_year}.pdf"
  local current_url="https://www.irs.gov/pub/irs-pdf/${name}"
  echo "Downloading ${prior_url} -> ${dest}"
  if try_download "${prior_url}" "${dest}" "${name}" "${expected_year}"; then
    return 0
  fi
  echo "Falling back to ${current_url} -> ${dest}"
  if try_download "${current_url}" "${dest}" "${name}" "${expected_year}"; then
    return 0
  fi
  if [ "${required}" = "optional" ]; then
    echo "Notice: ${name} (${expected_year}) is not available on irs.gov; awaiting IRS release." >&2
    UNAVAILABLE_FORMS+=("${name}")
    return 0
  fi
  echo "Error: could not download a ${expected_year} revision of ${name}" >&2
  exit 1
}

fetch_continuous_use_irs_form() {
  local name="$1"
  local dest="${OUT_DIR}/${name}"
  if cached_form_matches "${name}" "${dest}" && is_valid_pdf "${dest}"; then
    echo "Skipping ${name} (cached valid continuous-use PDF at ${dest})"
    return 0
  fi
  local current_url="https://www.irs.gov/pub/irs-pdf/${name}"
  echo "Downloading ${current_url} -> ${dest}"
  rm -f "${dest}.tmp"
  if ! curl -fsSL --retry 2 --retry-max-time 20 -A "${USER_AGENT}" "${current_url}" -o "${dest}.tmp"; then
    rm -f "${dest}.tmp"
    echo "Error: could not download continuous-use form ${name}" >&2
    exit 1
  fi
  if ! is_valid_pdf "${dest}.tmp"; then
    rm -f "${dest}.tmp"
    echo "Error: ${current_url} did not return a PDF" >&2
    exit 1
  fi
  if ! bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${name}" "${dest}.tmp" "${CHECKSUMS}"; then
    rm -f "${dest}.tmp"
    echo "Error: checksum mismatch for ${name} downloaded from ${current_url}" >&2
    exit 1
  fi
  mv "${dest}.tmp" "${dest}"
}

source "${ROOT_DIR}/scripts/dev/fetch-state-urls.sh"
source "${ROOT_DIR}/scripts/dev/fetch-browser-download.sh"

drop_empty_form_dir() {
  if [ -n "${OUT_DIR:-}" ]; then
    rmdir "${OUT_DIR}/states" "${OUT_DIR}" 2>/dev/null || true
  fi
}
trap drop_empty_form_dir EXIT

fetch_year_forms() {
  TAX_YEAR="$1"
  OUT_DIR="${ROOT_DIR}/assets/forms/${TAX_YEAR}"
  CHECKSUMS="${ROOT_DIR}/scripts/dev/forms-${TAX_YEAR}.sha256"
  mkdir -p "${OUT_DIR}"

  UNAVAILABLE_FORMS=()
  FAILED_STATE_FORMS=()

  IRS_FORMS=()
  entries="$("${BUN_BIN}" "${MANIFEST_CLI}" --year "${TAX_YEAR}" --irs-list)"
  while IFS= read -r line; do
    [ -n "${line}" ] && IRS_FORMS+=("${line}")
  done <<< "${entries}"
  STATE_FORMS=()
  entries="$("${BUN_BIN}" "${MANIFEST_CLI}" --year "${TAX_YEAR}" --state "${REQUESTED_STATE}" --list state-official)"
  while IFS= read -r line; do
    [ -n "${line}" ] && STATE_FORMS+=("${line}")
  done <<< "${entries}"
  AMENDMENT_STATE_FORMS=()
  entries="$("${BUN_BIN}" "${MANIFEST_CLI}" --year "${TAX_YEAR}" --state "${REQUESTED_STATE}" --list state-amendment)"
  while IFS= read -r line; do
    [ -n "${line}" ] && AMENDMENT_STATE_FORMS+=("${line}")
  done <<< "${entries}"

  for entry in ${IRS_FORMS[@]+"${IRS_FORMS[@]}"}; do
    [ -n "${entry}" ] || continue
    mode="${entry%% *}"
    file="${entry#* }"
    case "${mode}" in
      continuous) fetch_continuous_use_irs_form "${file}" ;;
      next_year) fetch_next_year_irs_form "${file}" ;;
      next_year_optional) fetch_next_year_irs_form "${file}" optional ;;
      tax_year) fetch_irs_form "${file}" ;;
      *)
        echo "Error: unknown fetch mode ${mode} for ${file}" >&2
        exit 1
        ;;
    esac
  done

  if [ "${#UNAVAILABLE_FORMS[@]}" -gt 0 ]; then
    echo "Unavailable ${TAX_YEAR} IRS forms: ${UNAVAILABLE_FORMS[*]}"
  fi

  for state_key in ${STATE_FORMS[@]+"${STATE_FORMS[@]}"}; do
    [ -n "${state_key}" ] || continue
    if ! fetch_state_form "${state_key}"; then
      FAILED_STATE_FORMS+=("${state_key}")
    fi
  done

  for amend_state_key in ${AMENDMENT_STATE_FORMS[@]+"${AMENDMENT_STATE_FORMS[@]}"}; do
    [ -n "${amend_state_key}" ] || continue
    if ! fetch_state_form "${amend_state_key}"; then
      FAILED_STATE_FORMS+=("${amend_state_key}")
    fi
  done

  if [ "${#FAILED_STATE_FORMS[@]}" -gt 0 ]; then
    echo "Error: failed to download ${#FAILED_STATE_FORMS[@]} state form template(s): ${FAILED_STATE_FORMS[*]}" >&2
    echo "Hint: set GH_TOKEN (for the pinned GitHub release mirror) or TAXHARNESS_FORMS_MIRROR_URL and re-run." >&2
    exit 1
  fi

  if [ "${REPAIR_CACHED_FORMS:-0}" = "1" ]; then
    local -a checker=(sha256sum)
    if ! command -v sha256sum >/dev/null 2>&1; then
      command -v shasum >/dev/null 2>&1 || { echo "Error: neither sha256sum nor shasum is available" >&2; exit 1; }
      checker=(shasum -a 256)
    fi
    if [ "${REQUESTED_STATE}" = "all" ]; then
      (cd "${OUT_DIR}" && "${checker[@]}" --check --strict --quiet "${CHECKSUMS}")
    else
      local scoped=" "
      for entry in ${IRS_FORMS[@]+"${IRS_FORMS[@]}"}; do [ -n "${entry}" ] && scoped="${scoped}${entry#* } "; done
      for state_key in ${STATE_FORMS[@]+"${STATE_FORMS[@]}"} ${AMENDMENT_STATE_FORMS[@]+"${AMENDMENT_STATE_FORMS[@]}"}; do
        [ -n "${state_key}" ] && scoped="${scoped}states/${state_key}.pdf "
      done
      (cd "${OUT_DIR}" && while read -r sum path || [ -n "${sum:-}" ]; do
        if [ -e "${path}" ] && [[ "${scoped}" == *" ${path} "* ]]; then printf '%s  %s\n' "${sum}" "${path}"; fi
      done < "${CHECKSUMS}" | "${checker[@]}" --check --strict --quiet)
    fi
  fi

  ls -lh "${OUT_DIR}"
  if [ -d "${OUT_DIR}/states" ]; then
    ls -lh "${OUT_DIR}/states"
  fi
}

for target_year in "${TARGET_YEARS[@]}"; do
  [ -n "${target_year}" ] || continue
  fetch_year_forms "${target_year}"
done
