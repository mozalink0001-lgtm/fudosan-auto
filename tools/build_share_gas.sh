#!/usr/bin/env bash
# share/gas/ の各ファイルを、Apps Script に貼り付けやすい1ファイル（share/gas_bundle/Code.gs）にまとめる
set -euo pipefail
cd "$(dirname "$0")/.."
out=share/gas_bundle/Code.gs
{
  echo "/**"
  echo " * 業者グループ用 売買物件の共有と検索 — Apps Script 用の1ファイル版（tools/build_share_gas.sh で share/gas/ から生成）"
  echo " * Apps Script の「コード.gs」の中身をすべて消して、このファイルの内容を貼り付けてください。"
  echo " */"
  for f in Config Sheets Gemini Match Line WebApp Setup; do
    echo; echo "// ===================== ${f}.gs ====================="; echo
    cat "share/gas/${f}.gs"
  done
} > "$out"
cp share/gas/appsscript.json share/gas_bundle/appsscript.json
echo "wrote $out ($(wc -l < "$out") lines)"
