"""
One-time download of the MediaPipe hand-tracking files into ./vendor
Run it while the PC is on the INTERNET (before you join the drone's Wi-Fi):

    python get_hand_files.py

Uses only the Python standard library, no pip install needed.
After this, the dashboard serves everything from ./vendor and needs no internet.
"""
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
VENDOR = os.path.normpath(os.path.join(HERE, "..", "client", "vendor"))
CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14"
MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"

FILES = [
    (CDN + "/vision_bundle.mjs", "vision_bundle.mjs"),
    (CDN + "/wasm/vision_wasm_internal.js", "wasm/vision_wasm_internal.js"),
    (CDN + "/wasm/vision_wasm_internal.wasm", "wasm/vision_wasm_internal.wasm"),
    (CDN + "/wasm/vision_wasm_nosimd_internal.js", "wasm/vision_wasm_nosimd_internal.js"),
    (CDN + "/wasm/vision_wasm_nosimd_internal.wasm", "wasm/vision_wasm_nosimd_internal.wasm"),
    (MODEL, "hand_landmarker.task"),
]


def download(url, rel):
    dest = os.path.join(VENDOR, *rel.split("/"))
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print(f"  have     {rel}")
        return True
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            got = 0
            while True:
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
                got += len(chunk)
                if total:
                    print(f"\r  getting  {rel}  {got * 100 // total}%", end="", flush=True)
        os.replace(tmp, dest)
        print(f"\r  done     {rel}  ({os.path.getsize(dest) / 1e6:.1f} MB)      ")
        return True
    except Exception as e:
        print(f"\r  FAILED   {rel}: {e}")
        if os.path.exists(tmp):
            os.remove(tmp)
        return False


if __name__ == "__main__":
    print("Downloading into", VENDOR)
    ok = [download(u, r) for u, r in FILES]
    if all(ok):
        print("\nAll files are in place. You can connect to the drone's Wi-Fi now.")
    else:
        print("\nSome files failed. Check the internet connection and run the script again.")
        sys.exit(1)