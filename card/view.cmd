@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [card] 找不到 node，请确认已安装 Node.js 并加入 PATH。
  pause
  exit /b 1
)

echo [card] 正在扫描角色卡并生成预览...
node build-preview.cjs
if errorlevel 1 (
  echo.
  echo 生成失败，请检查上面的报错。
  pause
  exit /b 1
)
echo.
echo 正在打开预览...（如果浏览器停在旧页面，按 Ctrl+F5 强制刷新）
start "" "preview.html"
