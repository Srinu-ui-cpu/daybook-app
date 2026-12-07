$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path -LiteralPath '.venv/Scripts/python.exe')) { py -3.12-64 -m venv .venv }
& .venv/Scripts/python.exe -m pip install -r requirements.txt --quiet
& .venv/Scripts/python.exe server.py
