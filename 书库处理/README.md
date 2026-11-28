# 书库处理（PDF → md 转换）

原型导入 PDF 时，`convertPdf` 调用 `studium.mineru`，将转换结果存入资料目录的 `mineru/`，再把各段 `full.md` 拷进 `正文/`。[原型导入代码](../原型/src/core/knowledge/materials.ts) · [资料设计](../docs/设计/记录/资料.md)

转换工具于 2026-10-05 从原 `proto/` 目录移出。10-18 移除了点与子句生成（原 M08）。10-24 原型去掉书库，同期移除了按目录切分（原 M07）、整库批量转换和模型调用。

## 运行

只用 Python 标准库，在本目录下运行。密钥只经环境变量（或不进 git 的 `.env`，见 `.env.example`）：`MINERU_TOKEN`。原型调用时只认环境变量。

```bash
cd 书库处理
python3 -m studium.mineru <书.pdf> --ranges 1-200,201-400 [--lang en] [--out 目录]   # 一本 PDF → md（MinerU）
```

- 每段页码一个子目录 `p<起>-<止>/`（`full.md` + `*_content_list.json` + `*_origin.pdf`），页段记在 `--out` 目录的 `source.json`。

## 文件

| 路径 | 内容 |
| --- | --- |
| `studium/mineru.py` | PDF → md（MinerU 精准解析 API，长书按 200 页分段）；密钥从环境变量或 `.env` 读 |
