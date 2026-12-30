p="ansible/roles/apps/templates/apps.nft.j2"
s=open(p).read()
a=s.index("table bridge codeqlick_apps_l2\ndelete")
b=s.index("table inet codeqlick_apps\ndelete")
s=s[:a]+s[b:]
open(p,"w").write(s)
p="ansible/roles/apps/files/codeqlick-apps"
s=open(p).read()
s=s.replace('  nft -s list chain bridge "$L2TABLE" prerouting\n',"  true\n")
open(p,"w").write(s)
p="test/apps.sh"
s=open(p).read()
s="\n".join(l for l in s.split("\n") if "bridge codeqlick_apps_l2" not in l and "arp saddr ip" not in l)
open(p,"w").write(s)
