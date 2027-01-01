@echo off
if not defined HANDLER_BIN_PATH set "HANDLER_BIN_PATH=%~dp0handler.cmd"
"%HANDLER_BIN_PATH%" agent ui-claude %*
