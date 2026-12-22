@echo off
setlocal
title Ane Brecho - Remover a impressao de etiquetas
net session >nul 2>&1
if errorlevel 1 (
    echo Clique com o botao direito neste arquivo e escolha "Executar como administrador".
    pause
    exit /b 1
)
"%~dp0nssm.exe" stop AnePrintAgent >nul 2>&1
"%~dp0nssm.exe" remove AnePrintAgent confirm
echo.
echo Removido. No CRM, em Etiquetas e impressao, aba Computadores, use "Revogar" neste computador.
echo Para apagar tudo, exclua a pasta C:\AneImpressao.
pause
