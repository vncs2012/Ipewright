import json
import os
import struct
import subprocess
import sys
import time


def send_frame(proc: subprocess.Popen, payload: dict) -> None:
    raw = json.dumps(payload).encode("utf-8")
    proc.stdin.write(struct.pack("<I", len(raw)) + raw)
    proc.stdin.flush()


def recv_frame(proc: subprocess.Popen) -> dict:
    header = proc.stdout.read(4)
    if len(header) < 4:
        raise RuntimeError("Driver closed stdout unexpectedly")
    (length,) = struct.unpack("<I", header)
    body = proc.stdout.read(length)
    return json.loads(body.decode("utf-8"))


def main() -> None:
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cli_js = os.path.join(repo_root, "packages", "playwright-core", "cli.js")

    t0 = time.perf_counter()
    proc = subprocess.Popen(
        ["node", cli_js, "run-driver"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        send_frame(
            proc,
            {
                "id": 1,
                "guid": "",
                "method": "initialize",
                "params": {"sdkLanguage": "python"},
                "metadata": {},
            },
        )
        created_types = []
        init_response = None
        while init_response is None:
            msg = recv_frame(proc)
            if msg.get("method") == "__create__":
                created_types.append(msg["params"].get("type"))
            if msg.get("id") == 1:
                init_response = msg
        boot_ms = round((time.perf_counter() - t0) * 1000, 2)
        if "error" in init_response:
            raise RuntimeError(f"Initialize failed: {init_response['error']}")

        result = {
            "pythonVersion": sys.version.split()[0],
            "driverCli": cli_js,
            "driverBootAndInitMs": boot_ms,
            "protocolCompatible": True,
            "createdTypesSample": sorted(set(created_types)),
        }
        print(json.dumps(result, indent=2))
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)


if __name__ == "__main__":
    main()
