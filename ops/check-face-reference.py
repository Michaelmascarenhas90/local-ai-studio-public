#!/usr/bin/env python3
"""Valida localmente uma referência FaceID e imprime um único JSON na última linha."""

import json
import sys

import cv2
from insightface.app import FaceAnalysis


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("uso: check-face-reference.py IMAGEM")
    image = cv2.imread(sys.argv[1])
    if image is None:
        raise ValueError("imagem inválida")
    analyzer = FaceAnalysis(name="buffalo_l", providers=["CPUExecutionProvider"])
    analyzer.prepare(ctx_id=0, det_size=(640, 640))
    faces = analyzer.get(image)
    details = []
    height, width = image.shape[:2]
    for face in faces:
        x1, y1, x2, y2 = [float(value) for value in face.bbox]
        details.append({
            "score": round(float(face.det_score), 4),
            "faceWidth": round(x2 - x1),
            "faceHeight": round(y2 - y1),
            "coverage": round(max(0, x2 - x1) * max(0, y2 - y1) / (width * height), 4),
        })
    print(json.dumps({"count": len(faces), "faces": details}, separators=(",", ":")))


if __name__ == "__main__":
    main()
