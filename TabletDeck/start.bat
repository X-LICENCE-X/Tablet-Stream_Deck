@echo off
title Tablet Deck
cd /d "%~dp0"
py server.py %*
pause
