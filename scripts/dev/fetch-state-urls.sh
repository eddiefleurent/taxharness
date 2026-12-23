#!/usr/bin/env bash

state_form_url() {
  local key="$1"
  local url
  url="$("${BUN_BIN}" "${ROOT_DIR}/scripts/dev/form-manifest.ts" --year "${TAX_YEAR}" --state-url "${key}")" || return 1
  [ -n "${url}" ] || return 1
  printf '%s\n' "${url}"
}

is_verified_state_pdf() {
  local rel="$1"
  local file="$2"
  is_valid_pdf "${file}" && bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${rel}" "${file}" "${CHECKSUMS}"
}

try_release_mirror_download() {
  local key="$1"
  local out="$2"
  local rel="states/${key}.pdf"
  local mirror_url="${TAXHARNESS_FORMS_MIRROR_URL:-}"
  if [ -n "${mirror_url}" ]; then
    local base="${mirror_url%/}"
    if [ -d "${base}" ]; then
      local candidate
      for candidate in "${base}/${key}.pdf" "${base}/states/${key}.pdf"; do
        rm -f "${out}"
        if [ -f "${candidate}" ] && cp "${candidate}" "${out}" && is_verified_state_pdf "${rel}" "${out}"; then
          return 0
        fi
        rm -f "${out}"
      done
    else
      local candidate_url
      for candidate_url in "${base}/${key}.pdf" "${base}/states/${key}.pdf"; do
        rm -f "${out}"
        if curl -fsSL "${candidate_url}" -o "${out}" >/dev/null 2>&1 && is_verified_state_pdf "${rel}" "${out}"; then
          return 0
        fi
        rm -f "${out}"
      done
    fi
  fi
  local repo="${GITHUB_REPOSITORY:-eddiefleurent/taxharness}"
  local tag="forms-${TAX_YEAR}-mirror"
  local token="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
  if [ -n "${token}" ]; then
    local release_json asset_url
    release_json="$(curl -fsSL -H "Authorization: Bearer ${token}" -H "Accept: application/vnd.github+json" "https://api.github.com/repos/${repo}/releases/tags/${tag}" 2>/dev/null)" || return 1
    asset_url="$(printf '%s' "${release_json}" | "${BUN_BIN}" -e 'const data = JSON.parse(await Bun.stdin.text()); const name = process.argv[1]; const a = (data.assets || []).find((x) => x.name === name); if (a && a.url) console.log(a.url);' "${key}.pdf" 2>/dev/null)" || return 1
    [ -n "${asset_url}" ] || return 1
    if curl -fsSL -H "Authorization: Bearer ${token}" -H "Accept: application/octet-stream" "${asset_url}" -o "${out}" >/dev/null 2>&1 &&
      is_verified_state_pdf "${rel}" "${out}"; then
      return 0
    fi
    rm -f "${out}"
  fi
  if command -v gh >/dev/null 2>&1 &&
    gh release download "${tag}" \
      --repo "${repo}" \
      --pattern "${key}.pdf" \
      --output "${out}" \
      --clobber >/dev/null 2>&1 &&
    is_verified_state_pdf "${rel}" "${out}"; then
    return 0
  fi
  rm -f "${out}"
  # Release assets can be fetched directly without the gh CLI when the
  # repository release is publicly readable or anonymously proxied.
  if curl -fsSL "https://github.com/${repo}/releases/download/${tag}/${key}.pdf" -o "${out}" >/dev/null 2>&1 &&
    is_verified_state_pdf "${rel}" "${out}"; then
    return 0
  fi
  rm -f "${out}"
  return 1
}

download_state_pdf() {
  local url="$1"
  local dest="$2"
  local rel="$3"
  rm -f "${dest}.tmp"
  if curl -fsSL -A "${USER_AGENT}" "${url}" -o "${dest}.tmp" && is_valid_pdf "${dest}.tmp"; then
    if bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${rel}" "${dest}.tmp" "${CHECKSUMS}"; then
      return 0
    fi
    echo "Warning: checksum mismatch for ${rel} downloaded from ${url}" >&2
    rm -f "${dest}.tmp"
    return 1
  fi
  rm -f "${dest}.tmp"
  # Some state sites (e.g. tax.colorado.gov) reject custom/bot User-Agents
  # with HTTP 403; retry with curl's default User-Agent before falling back.
  if curl -fsSL "${url}" -o "${dest}.tmp" && is_valid_pdf "${dest}.tmp"; then
    echo "Retried ${url} with default curl User-Agent"
    if bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${rel}" "${dest}.tmp" "${CHECKSUMS}"; then
      return 0
    fi
    echo "Warning: checksum mismatch for ${rel} downloaded from ${url}" >&2
  fi
  rm -f "${dest}.tmp"
  return 1
}

fetch_state_form() {
  local key="$1"
  local rel="states/${key}.pdf"
  local dest="${OUT_DIR}/${rel}"
  mkdir -p "$(dirname "${dest}")"
  if cached_form_matches "${rel}" "${dest}" && is_valid_pdf "${dest}"; then
    echo "Skipping ${rel} (cached verified ${TAX_YEAR} PDF at ${dest})"
    return 0
  fi
  local url
  url="$(state_form_url "${key}")" || {
    echo "Error: no download URL configured for state template ${key}" >&2
    return 1
  }
  echo "Downloading ${url} -> ${dest}"
  if ! download_state_pdf "${url}" "${dest}" "${rel}"; then
    echo "Falling back to pinned release mirror for ${rel}"
    if ! try_release_mirror_download "${key}" "${dest}.tmp" || ! is_verified_state_pdf "${rel}" "${dest}.tmp"; then
      rm -f "${dest}.tmp"
      echo "Falling back to browser download for ${rel}"
      if ! try_browser_download "${url}" "${dest}.tmp" || ! is_verified_state_pdf "${rel}" "${dest}.tmp"; then
        rm -f "${dest}.tmp"
        echo "Error: could not download a verified ${TAX_YEAR} PDF for ${rel} from ${url}" >&2
        echo "Hint: set GH_TOKEN (for the pinned GitHub release mirror) or TAXHARNESS_FORMS_MIRROR_URL (base URL serving ${key}.pdf) and re-run." >&2
        return 1
      fi
    fi
  fi
  if ! bash "${ROOT_DIR}/scripts/dev/verify-form-checksum.sh" "${rel}" "${dest}.tmp" "${CHECKSUMS}"; then
    rm -f "${dest}.tmp"
    echo "Error: checksum mismatch for ${rel} downloaded from ${url}" >&2
    return 1
  fi
  mv "${dest}.tmp" "${dest}"
}
