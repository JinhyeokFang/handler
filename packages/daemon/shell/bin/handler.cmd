@echo off
setlocal
set "HANDLER_AS="
if not defined HANDLER_NODE set "HANDLER_NODE=node"
"%HANDLER_NODE%" "%~dp0..\..\..\cli\dist\main.js" %*
