# Start receipt exercise / 启动回执练习

This standalone Python 3.9+ example uses synthetic data. It is not a Fundlix wire
format or a deployment command. It never contacts a host. Run from this directory.

这个独立示例只使用 Python 3.9+ 标准库和合成数据。它不会连接主机，格式仅供教学，
不属于 Fundlix 的部署接口。在当前目录执行以下命令。

```sh
python3 -I -B test_verify.py -v
```

For a manual check, make two disposable files in a new scratch directory.
Change only the challenge on the second attempt, leaving a healthy receipt intact.
Use the same interpreter and working directory throughout.

手动复现时，先用临时目录保存合成文件。第二次只改变请求的随机值，回执保持不变。

```sh
python3 -B - <<'PY'
import json, tempfile, time
from pathlib import Path
from test_verify import APPROVED, fixture
from verify import main

request, receipt = fixture(int(time.time()))
with tempfile.TemporaryDirectory() as folder:
    a, b = Path(folder) / "request.json", Path(folder) / "receipt.json"
    b.write_text(json.dumps(receipt), encoding="utf-8")
    for nonce in ("a" * 64, "c" * 64):
        request["nonce"] = nonce
        a.write_text(json.dumps(request), encoding="utf-8")
        print("exit", main([a, b, APPROVED]), flush=True)
PY
```

The first check returns 0 and prints `started`. The second returns 1 and writes
`unconfirmed` to stderr. Neither outcome causes any service action.

首次返回 0 并输出 `started`，第二次返回 1 并向标准错误输出 `unconfirmed`。两次都不执行服务操作。

## Contract / 约定

`python3 -I -B verify.py REQUEST.json RECEIPT.json APPROVED_SHA256` accepts two
UTF-8 JSON objects of at most 8192 bytes each. See `fixture()` for the exact keys.
Timestamps use Unix seconds. The request expires after 900 seconds. Hash the
ASCII text of the 64 lowercase hex nonce characters, not decoded bytes.
Supply the package SHA-256 separately from a trusted release record. A healthy
no-op uses `started: []` and `result: "already-running"`.

文件分别限制在 8192 字节内，字段以 `fixture()` 为准。使用 Unix 秒，窗口 900 秒。
对 64 位小写十六进制随机串的 ASCII 文本计算 SHA-256。安装包摘要须从可信发布记录独立取得。
健康且无操作时，启动列表为空，结果为 `already-running`。

A matching hash only correlates a response. Authenticate the source separately.
The test constants are not random. The caller must enforce authorization, replay
protection, lease ownership, and live observations. A repeated valid receipt can
pass twice within the window. No process or database state is examined.

摘要只关联请求。示例常量没有随机性。调用方仍需验证来源和权限、防重放，并在主机上确认
实际进程、租约归属和健康情况。窗口内的同一份有效回执可重复通过检查。
