# 音乐解密参考实现

`audio_unlock.py` 是音乐解密工作台的独立 Python 参考实现，只做容器解析、解密与元数据解析；浏览器端的完整交互、批量/文件夹输出见根目录构建出的 `音乐平台加密音频转换工具/音乐解密工作台.html`，其源码为 `ALAC-Encoder/workbench/frontend/decrypt-original.html`。

## 支持范围

- 网易云 `.ncm`：AES-128-ECB 解出 RC4 密钥与 JSON，再解密音频。
- 酷狗 `.kgm` / `.kgma`：KGM 与 VPR 两种魔数的逐字节非线性流密码。

> 仅处理你自己拥有或有权处理的本地文件。仓库不附带任何真实歌曲或加密样本。

## 安装与运行

```powershell
python -m pip install pycryptodome
python .\music-decrypt\audio_unlock.py "输入.ncm" ".\输出目录"
```

不指定输出目录时，输出写到输入文件所在目录（具体文件名由解密出的元数据推断）。解密后得到的是原始音频字节；后续如需整理封面/转 ALAC，可交给 ALAC 工作台处理。

## 许可证

GPL-3.0-only。算法研究参考 [0x77fe/AudioDecrypt](https://github.com/0x77fe/AudioDecrypt)（GPL-3.0）；完整说明见根目录 `THIRD_PARTY_NOTICES.md`。
