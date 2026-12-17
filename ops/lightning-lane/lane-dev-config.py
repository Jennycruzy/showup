import os, re, secrets

BASE = "/opt/showup/offckb-data/offckb-nodejs/devnet/fiber/nodes/1/config.yml"
SUDT_ARGS = "0x4472b33b4e1845ebe82f2ce5f511bbe012f144c5f3d7b539909adffc83ccda61"
SUDT = '{"code_hash":"0x6283a479a3cf5d4276cd93594de9f1827ab9b55c7b05b3d28e4c2e0a696cfefd","hash_type":"type","args":"%s"}' % SUDT_ARGS
src = open(BASE).read()
src = re.sub(r"\nlsp:\n(?:[ #].*\n|\n)*", "\n", src)
src = src.replace("chain: ../../../specs/dev.toml", "chain: /opt/showup/offckb-data/offckb-nodejs/devnet/specs/dev.toml")
assert "/devnet/specs/dev.toml" in src
for name, p2p, rpc in [("dev-cch", 8358, 21758), ("dev-host", 8368, 21768)]:
    d = f"/opt/showup/ln-lane/{name}"
    os.makedirs(f"{d}/ckb", exist_ok=True)
    if not os.path.exists(f"{d}/ckb/key"):
        with open(f"{d}/ckb/key", "w") as f:
            f.write(secrets.token_hex(32))
        os.chmod(f"{d}/ckb/key", 0o600)
    s = src.replace("listening_addr: /ip4/127.0.0.1/tcp/8344", f"listening_addr: /ip4/127.0.0.1/tcp/{p2p}")
    s = s.replace("listening_addr: 127.0.0.1:21714", f"listening_addr: 127.0.0.1:{rpc}")
    s = s.replace("announced_node_name: offckb-fnn-1", f"announced_node_name: showup-lane-{name}")
    assert f"tcp/{p2p}" in s and f"127.0.0.1:{rpc}" in s, name
    if name == "dev-cch":
        s = s.replace("  enabled_modules:\n    - channel", "  enabled_modules:\n    - cch\n    - channel", 1)
        s = re.sub(r"\nservices:\n(?:  - .*\n)*", "\n", s)
        s += f"""cch:
  lnd_rpc_url: "https://localhost:10009"
  lnd_cert_path: "/opt/showup/ln-lane/lnd-init/lnd-ingrid/tls.cert"
  wrapped_btc_type_script_args: "{SUDT_ARGS}"
  wrapped_btc_type_script: '{SUDT}'
services:
  - fiber
  - rpc
  - ckb
  - cch
"""
    else:
        s = re.sub(r"\nservices:\n(?:  - .*\n)*", "\nservices:\n  - fiber\n  - rpc\n  - ckb\n", s)
    open(f"{d}/config.yml", "w").write(s)
print("ok")
