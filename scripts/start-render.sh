#!/bin/sh
set -eu
node build/scripts/check-deploy.js
node build/scripts/check-pdf.js
exec node build/server/index.js
