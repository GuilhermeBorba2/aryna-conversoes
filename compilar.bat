@echo off
chcp 65001 >nul
title Compilar Aryna Conversoes
cd /d "%~dp0"

where go >nul 2>nul
if not errorlevel 1 goto temgo

echo Go nao encontrado. Instalando pelo winget (pode pedir confirmacao)...
winget install -e --id GoLang.Go --accept-source-agreements --accept-package-agreements
set "PATH=%PATH%;%ProgramFiles%\Go\bin"
where go >nul 2>nul
if errorlevel 1 goto semgo

:temgo
go version
echo.
echo Baixando bibliotecas...
go mod tidy
if errorlevel 1 goto falhou

echo.
echo Gerando icone e informacoes do programa...
go run github.com/tc-hib/go-winres@v0.3.3 make --arch amd64
if errorlevel 1 echo (sem icone: seguindo assim mesmo)

echo.
echo Compilando...
set GOOS=windows
set GOARCH=amd64
set CGO_ENABLED=0
if not exist dist mkdir dist
go build -trimpath -ldflags "-H=windowsgui -s -w" -o dist\ArynaConversoes.exe .
if errorlevel 1 goto falhou
if exist dist\ConversorGeo.exe del dist\ConversorGeo.exe
echo.
echo Pronto: %~dp0dist\ArynaConversoes.exe
pause
exit /b 0

:semgo
echo.
echo Nao consegui instalar o Go. Instale em https://go.dev/dl e rode este arquivo de novo.
pause
exit /b 1

:falhou
echo.
echo Algo deu errado. Veja a mensagem acima.
pause
exit /b 1
