#!/bin/sh
env | grep -E '^(HERDR|HANDLER?)_' > build-env.txt
printf '%s\n' "$1" >> built.txt
