#!/bin/sh
# Sourced by the platform entry points.
karte_sharing() {
    library_dir=$1
    shift
    python=${KARTE_SHARING_PYTHON:-python3}
    if ! command -v "$python" >/dev/null 2>&1; then
        printf '%s\n' 'Python 3 が必要です。' >&2
        return 1
    fi
    exec "$python" -B "$library_dir/../unix/sharing.py" "$@"
}
