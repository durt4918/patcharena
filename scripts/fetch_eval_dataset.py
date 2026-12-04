import json
import os
from pathlib import Path
import httpx

OUTPUT_PATH = Path("evals/dataset/issues.json")


def main() -> None:
    headers = {"Accept": "application/vnd.github+json"}
    if token := os.getenv("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {token}"

    resp = httpx.get(
        "https://api.github.com/repos/fastapi/fastapi/issues",
        params={"state": "closed", "labels": "bug", "per_page": 60},
        headers=headers,
        timeout=30.0,
    )
    resp.raise_for_status()

    issues = []
    for item in resp.json():
        if "pull_request" in item:
            continue
        body = (item.get("body") or "").strip()
        if len(body) < 120:
            continue
        issues.append(
            {
                "number": item["number"],
                "title": item["title"],
                "url": item["html_url"],
                "body": body[:4000],
            }
        )
        if len(issues) == 30:
            break

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(json.dumps(issues, indent=2), encoding="utf-8")
    print(f"Saved {len(issues)} real FastAPI bug issues to {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
