#!/usr/bin/env bash
set -euo pipefail

readonly AI_HOME="${HOME}/ai"
readonly COMFY_DIR="${AI_HOME}/apps/ComfyUI"

# Optional extra ComfyUI flags for performance experiments, split on whitespace,
# e.g. COMFY_EXTRA_ARGS="--use-sage-attention --fast fp16_accumulation".
extra_args=()
if [[ -n "${COMFY_EXTRA_ARGS:-}" ]]; then
  read -r -a extra_args <<< "${COMFY_EXTRA_ARGS}"
fi

exec "${COMFY_DIR}/.venv/bin/python" "${COMFY_DIR}/main.py" \
  --listen 127.0.0.1 \
  --port 8188 \
  --extra-model-paths-config "${AI_HOME}/config/extra_model_paths.yaml" \
  --output-directory "${AI_HOME}/outputs/images" \
  --disable-auto-launch \
  "${extra_args[@]}"
