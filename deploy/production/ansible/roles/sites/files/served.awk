# Which files of `nginx -T` (every file Nginx loads, each after a "# configuration file <path>:"
# line) serve one of the names given as -v names="a b"? Prints each such file once, and nothing
# else: the configuration of other projects is never printed. Comments are ignored. A name matches
# exactly, by a leading-dot name (.example.com is example.com and every subdomain) or by a leading
# wildcard (*.example.com is every subdomain). A server_name may be on one line with its whole
# server block, or its value on the next line.
function hit(p, k) {
  if (p == k) return 1
  if (substr(p, 1, 2) == "*.") return length(k) > length(p) - 1 && substr(k, length(k) - length(p) + 2) == substr(p, 2)
  if (substr(p, 1, 1) == ".") return k == substr(p, 2) || (length(k) >= length(p) && substr(k, length(k) - length(p) + 1) == p)
  return 0
}
function flush(   t, v, n, i, parts, k) {
  t = buf
  buf = ""
  while (match(t, /server_name[ \t\r\n]+[^;]+;/)) {
    v = substr(t, RSTART + 11, RLENGTH - 12)
    t = substr(t, RSTART + RLENGTH)
    n = split(v, parts, /[ \t\r\n]+/)
    for (i = 1; i <= n; i++)
      for (k in want)
        if (parts[i] != "" && hit(parts[i], k) && !(file in seen)) {
          seen[file] = 1
          print file
        }
  }
}
BEGIN {
  n = split(names, a, " ")
  for (i = 1; i <= n; i++) want[a[i]] = 1
}
/^# configuration file / {
  flush()
  file = $0
  sub(/^# configuration file /, "", file)
  sub(/:$/, "", file)
  next
}
{
  sub(/#.*/, "")
  buf = buf "\n" $0
}
END { flush() }
