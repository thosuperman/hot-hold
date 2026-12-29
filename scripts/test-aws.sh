#!/usr/bin/env bash
# Runs type checks, all tests (simulated calls included) and the dependency audit on AWS CodeBuild.
# Needs AWS_PROFILE and HOT_HOLD_CI_BUCKET. Uploads only files that Git would track.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${HOT_HOLD_CI_BUCKET:?Set HOT_HOLD_CI_BUCKET}"
export AWS_PAGER=""
zip_file="$(mktemp -d)/src.zip"
trap 'rm -rf "$(dirname "$zip_file")"' EXIT
git ls-files --cached --others --exclude-standard | grep -v '^\.env$' | zip -q -@ "$zip_file"
aws s3 cp --quiet "$zip_file" "s3://$HOT_HOLD_CI_BUCKET/src.zip"
id=$(aws codebuild start-build --project-name hot-hold-tests --query build.id --output text)
echo "Build $id"
while :; do
  status=$(aws codebuild batch-get-builds --ids "$id" --query 'builds[0].buildStatus' --output text)
  [ "$status" = IN_PROGRESS ] || break
  sleep 4
done
sleep 3
aws logs get-log-events --log-group-name /aws/codebuild/hot-hold-tests --log-stream-name "${id#*:}" \
  --start-from-head --limit 3000 --query 'events[].message' --output json \
  | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0)).join(""))' \
  | grep -v '^\[Container\]' || true
echo "$status"
[ "$status" = SUCCEEDED ]
