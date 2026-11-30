#!/bin/sh
# One HTTP request on stdin, the file on stdout. Stands in for the panel's static files.
read -r _ path _
while IFS= read -r line; do [ "${#line}" -le 1 ] && break; done
file="$ROOT$path"
if [ -f "$file" ]; then
  printf 'HTTP/1.0 200 OK\r\nContent-Length: %s\r\n\r\n' "$(wc -c <"$file")"
  cat "$file"
else
  printf 'HTTP/1.0 404 Not Found\r\nContent-Length: 0\r\n\r\n'
fi
