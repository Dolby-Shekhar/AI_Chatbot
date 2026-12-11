#!/bin/bash
set -eu

mkdir -p "${DATA_DIR:-data}"
exec node server.js
