@echo off
setlocal
title Ane Brecho - Impressao de etiquetas

rem Precisa de administrador para criar o servico: pede sozinho.
net session >nul 2>&1
if errorlevel 1 (
    if "%~1"=="--elevado" goto semadmin
    echo Pedindo permissao de administrador...
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '--elevado' -Verb RunAs" >nul 2>&1
    if errorlevel 1 goto semadmin
    exit /b 0
)

rem ORIGEM sem a barra final: "C:\pasta\" faria o \" virar aspa literal nos comandos.
set "ORIGEM=%~dp0"
set "ORIGEM=%ORIGEM:~0,-1%"
set "PASTA=C:\AneImpressao"
set "SERVICO=AnePrintAgent"

echo.
echo ==================================================
echo   Ane Brecho - Instalacao da impressao de etiquetas
echo ==================================================
echo.

if not exist "%ORIGEM%\ane-print-agent.exe" goto naoextraido
if not exist "%ORIGEM%\SumatraPDF.exe" goto naoextraido
if not exist "%ORIGEM%\AneRawPrint.exe" goto naoextraido
if not exist "%ORIGEM%\nssm.exe" goto naoextraido

sc query "%SERVICO%" >nul 2>&1
if not errorlevel 1 (
    echo Atualizando a instalacao que ja existe...
    "%ORIGEM%\nssm.exe" stop "%SERVICO%" >nul 2>&1
    "%ORIGEM%\nssm.exe" remove "%SERVICO%" confirm >nul 2>&1
    timeout /t 3 /nobreak >nul
)

if /i "%ORIGEM%"=="%PASTA%" goto copiado
if not exist "%PASTA%" mkdir "%PASTA%"
copy /y "%ORIGEM%\*.exe" "%PASTA%\" >nul
if errorlevel 1 goto falhacopia
copy /y "%ORIGEM%\*.bat" "%PASTA%\" >nul
copy /y "%ORIGEM%\*.txt" "%PASTA%\" >nul
:copiado

"%PASTA%\ane-print-agent.exe" --parear
if errorlevel 1 goto semcodigo

"%PASTA%\nssm.exe" install "%SERVICO%" "%PASTA%\ane-print-agent.exe" >nul
if errorlevel 1 goto falhaservico
"%PASTA%\nssm.exe" set "%SERVICO%" AppDirectory "%PASTA%" >nul
"%PASTA%\nssm.exe" set "%SERVICO%" DisplayName "Ane Brecho - Impressao de etiquetas" >nul
"%PASTA%\nssm.exe" set "%SERVICO%" Description "Recebe as etiquetas do CRM da Ane Brecho e imprime nas impressoras deste computador." >nul
"%PASTA%\nssm.exe" set "%SERVICO%" Start SERVICE_AUTO_START >nul
"%PASTA%\nssm.exe" set "%SERVICO%" AppStdout "%PASTA%\agente.log" >nul
"%PASTA%\nssm.exe" set "%SERVICO%" AppStderr "%PASTA%\agente.log" >nul
"%PASTA%\nssm.exe" set "%SERVICO%" AppRotateFiles 1 >nul
"%PASTA%\nssm.exe" set "%SERVICO%" AppRotateBytes 1048576 >nul
"%PASTA%\nssm.exe" set "%SERVICO%" AppExit Default Restart >nul
"%PASTA%\nssm.exe" set "%SERVICO%" AppRestartDelay 5000 >nul
"%PASTA%\nssm.exe" start "%SERVICO%" >nul 2>&1
timeout /t 5 /nobreak >nul
sc query "%SERVICO%" | find "RUNNING" >nul
if errorlevel 1 goto falhaservico

echo.
echo ==================================================
echo   PRONTO. A impressao ja esta funcionando em segundo plano
echo   e volta sozinha quando o computador ligar.
echo ==================================================
echo.
echo Impressoras encontradas neste computador:
"%PASTA%\AneRawPrint.exe" --listar
echo.
echo Agora, no CRM: Etiquetas e impressao, aba Impressoras, Nova impressora.
echo Escolha este computador e a impressora, e use "Imprimir teste".
echo.
pause
exit /b 0

:semadmin
echo.
echo [ERRO] Clique com o botao direito neste arquivo e escolha "Executar como administrador".
goto fim
:naoextraido
echo [ERRO] Faltam arquivos. Clique com o botao direito no .zip, escolha "Extrair tudo"
echo e abra o instalar.bat de dentro da pasta extraida.
goto fim
:falhacopia
echo [ERRO] Nao foi possivel copiar os arquivos para %PASTA%.
echo Reinicie o computador e tente de novo. Se continuar, o antivirus pode estar bloqueando.
goto fim
:semcodigo
echo.
echo [ERRO] O computador ainda nao foi autorizado, entao a impressao nao foi ligada.
echo Rode este instalador de novo quando puder digitar o codigo no CRM.
goto fim
:falhaservico
echo.
echo [ERRO] O programa foi copiado, mas nao ficou em execucao.
echo Envie o arquivo %PASTA%\agente.log para o suporte.
:fim
echo.
pause
exit /b 1
