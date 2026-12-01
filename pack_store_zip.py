import json
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EXCLUDE_DIRS = {".git", ".github", "tests", "node_modules", "__pycache__"}
EXCLUDE_FILES = {
    ".gitignore",
    ".gitattributes",
    "license",
    "readme.md",
    "user_guide.md",
    "package.json",
    "package-lock.json",
    "pack_store_zip.py",
    "pack_store_zip.bat",
}


def main():
    manifest_path = ROOT / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    version = manifest["version"]

    out_dir = ROOT.parent / "releases"
    out_dir.mkdir(parents=True, exist_ok=True)
    zip_path = out_dir / f"X_Threads_AI_Bookmark_Manager_v{version}.zip"

    count = 0
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [d for d in dirnames if d.lower() not in EXCLUDE_DIRS]
            for fn in sorted(filenames):
                lower = fn.lower()
                if lower in EXCLUDE_FILES or lower.endswith((".zip", ".test.js", ".md")):
                    continue
                full_path = Path(dirpath) / fn
                arcname = full_path.relative_to(ROOT).as_posix()
                zf.write(full_path, arcname)
                count += 1

    print(f"✅ 打包完成（共 {count} 個正式檔案）：{zip_path}")


if __name__ == "__main__":
    main()