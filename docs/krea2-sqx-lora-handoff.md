# Krea 2 对照实测与苏祈雪 LoRA 交接

更新于 2026-11-29。下一段对话从 Krea 2 苏祈雪专用 LoRA 的训练准备开始。本轮完成了权重部署、ComfyUI 与原生 C++ 对照、三图身份参考和裁脸实验。各项结果来自已保存的 PNG 和运行记录。

## 目标和工程入口

长期目标是在本机 RTX 4060 Laptop 8 GB 上，为 RP 正文和微信快速生成有自然手机照片质感的苏祈雪图片。换发色、衣着、场景和角度后，仍要保留脸型及五官关系，同时服从本轮画面。已有 Qwen 2.1 Turbo 加苏祈雪专用 LoRA 的链路可作质量和速度基线。Krea 2 目前使用社区通用编辑 LoRA，专用 LoRA 的训练器、底模、目标层和导出格式还待选定。

| 本机目录 | 职责 |
| --- | --- |
| `C:/Users/25428/Desktop/File_About/RP` | RP、微信、角色卡、参考图片和交接文档 |
| `C:/Users/25428/Desktop/File_About/RP-train` | Qwen 人物 LoRA 的选图、训练脚本、数据包和结果，可参考其组织方式 |
| `C:/Users/25428/Desktop/File_About/RP-image-center` | OpenAI Images 兼容网关、队列、调试台和原生推理。现有网关的正式工作流仍是 Qwen |

已有 Qwen 专用权重是 `sqx-1326-all44-transformer.safetensors`，触发词为 `sqxv9`，训练底模为 Qwen-Image-2.1-Turbo BF16。Qwen 的 GH 编辑 LoRA 和 SQX 人物 LoRA 都绑定 Qwen 架构。Krea 2 本轮在云端用独立原生服务和 ComfyUI 做试验，尚未接入 RP-image-center 的模型列表。[三仓交接](./RP-RPTrain-RPImageCentre.md) · [现有训练入口](../../RP-train/README.md) · [Qwen 1326 步权重](../../RP-train/results/sqx-1326-all44-transformer.safetensors)

## 本机 5 分钟的原因

本机最近保留的 6 个成功任务平均约 329 秒。代表性微信图为 768×1024、单参考、9 步，总耗时 337 秒，采样 301.84 秒，排队不到 1 秒，没有低显存重试。当前本机 Qwen 用 Vulkan、`params_backend=disk`、5.5 GiB 显存管理预算。最新样本在日志里有约 298 次底模分段加载，报告的加载耗时累计约 188 秒，属于采样路径中的开销。底模约 6.76 GiB，权重和计算缓冲区需随采样腾挪。空闲 30 秒退出引擎还会增加下一张的启动开销。

Krea 2 工作流里的 INT8 底模约 12.57 GiB，4B FP8 编码器约 4.88 GiB，整套权重照搬到 4060 8 GB 上，仍会面临显存换入换出。更小的 Turbo Q4_K_M GGUF 约 6.72 GiB，可作为后续本机推理候选。当前完成的速度对照来自云端 RTX 4090D，4060 上的 Krea 2 速度及量化后画质还待实测。[现有本机配置说明](../../RP-image-center/README.md#环境与配置) · [本机原生推理日志](../../RP-image-center/logs/native.log) · [Krea 2 Turbo GGUF](https://huggingface.co/realrebelai/KREA-2_GGUFs/tree/main/TURBO)

## 云端环境和可复用素材

AutoDL 的西北 B 区 491 号旧实例缺空闲 GPU。实际克隆成功的目标是 **西北 B 区 613 号**，单张 RTX 4090D 24 GB，复制了系统盘和数据盘，复用 PyTorch 2.8 / CUDA 12.8 和旧实例已有的原生 C++ 构建。用户将当日定时关机设为北京时间 18:00。新会话先查实例是否可用及数据盘是否仍在。已保存的本机结果足以查看本轮实验。

云端实验目录为 `/root/autodl-tmp/krea2-benchmark`。JupyterLab 终端可执行：

```bash
cd /root/autodl-tmp/krea2-benchmark
bash status.sh
ls results
```

`status.sh` 报告分片进度、已校验权重和已生成 PNG。下载脚本按公开 SHA-256 校验后才把临时文件改为正式文件名。本轮底模、编码器、VAE、完整版编辑 LoRA 和 r64 版均已到位并完成实验。底模和编码器在 ModelScope 分片续传，编辑 LoRA 在 Hugging Face 镜像续传。云端测试使用独立端口，同一时刻串行跑一个引擎以控制显存干扰。

| 组件 | 本轮采用的文件或版本 |
| --- | --- |
| Krea 2 Turbo 底模 | `krea2_turbo_int8_convrot.safetensors` |
| 视觉文本编码器 | `qwen3vl_4b_fp8_scaled.safetensors` |
| VAE | Comfy-Org 打包的 `qwen_image_vae.safetensors`，两端实测共用 |
| 社区编辑 LoRA | `krea2_identity_edit_v1_2.safetensors` 用于身份实验，`krea2_identity_edit_v1_2_r64.safetensors` 用于双图大画幅压测 |
| ComfyUI | `c2638ce6c00e3426c48d56a775bc46e9a8464094` |
| ComfyUI-Krea2Edit | `86f886dac23013d88996e3a2e99093ba44d322fb` |
| 原生引擎 | `stable-diffusion.cpp` `79dc7ca`，CUDA |

用户提供的工作流位于 `C:/Users/25428/Desktop/upan/tmp/工作流/工作流（08.21更新）`。本轮沿用《krea2-图像编辑-整合流》的核心路径，图生图用 `Krea2EditGroundedEncode` 接参考图做语义编码，用 `Krea2EditModelPatch` 接 VAE latent 做外观条件。保留 `target_latent` 连线，把参考图的 VAE 编码移到采样前。可编辑的文生图、单图编辑、双图编辑 JSON 已放入云端 `ComfyUI/user/default/workflows/`，本机压缩包也有副本。API 版测试图采用相同核心节点，原模板中的风格选择和其他编辑分支未逐项验收。[模型权重](https://huggingface.co/Comfy-Org/Krea-2/tree/main) · [编辑 LoRA 权重](https://huggingface.co/conradlocke/krea2-identity-edit/tree/main) · [ComfyUI 编辑节点](https://github.com/lbouaraba/comfyui-krea2edit/tree/86f886dac23013d88996e3a2e99093ba44d322fb) · [原生 Krea 2 Turbo 编辑配方](https://github.com/leejet/stable-diffusion.cpp/blob/79dc7ca/examples/server/recipes/krea2-turbo-edit.json)

## 4090D 实测

两端使用相同的 INT8 底模、4B FP8 编码器、VAE 和相应编辑 LoRA，固定画幅、提示词、对应种子、Euler、CFG 1 和步数。ComfyUI 用 `simple` 调度，原生端传按该调度计算的 sigma 表。本轮文生图 8 步，编辑 10 步。热机连续运行同提示词，种子从 42 改为 43，包含各自的缓存行为。两端随机数、参考预处理和编辑实现存在差异。普通卧室编辑的 ComfyUI 默认模式遇到 `VRAM grow failed`，使用 `--disable-dynamic-vram --lowvram --reserve-vram 1.0` 后跑通。表中耗时为客户端提交至取回结果所用时间。

| 用例 | C++ 原生 | ComfyUI |
| --- | ---: | ---: |
| 文生图首张，768×1024 | 9.871 秒 | 15.017 秒 |
| 文生图热机，768×1024 | 2.790 秒 | 10.027 秒 |
| 卧室单参考，768×1024 | 31.604 秒 | 52.169 秒 |
| 卧室双参考，768×1024 | 40.505 秒 | 65.679 秒 |
| 卧室三参考，768×1024 | 37.627 秒，峰值 22,940 MiB | 当前节点只有两个参考输入 |
| 双参考，1024×1536，r64 LoRA | 80.128 秒，峰值 24,083 MiB | 80.479 秒，峰值 24,038 MiB |

原生 C++ 在本轮小画幅文生图和普通编辑更快，双参考大画幅基本持平。原生验证了三张参考可用，未试四张或更高数量。现有 Qwen 网关在同一云机、768×1024 的咖啡馆样例用时 11.13 秒文生图、11.07 秒单参考编辑。卧室短提示词样例的 Qwen 1、2、3 张整图参考分别为 11.09、14.15、21.50 秒，使用现有 SQX LoRA。不同模型按各自的日常配置运行，画质和速度对比包含各自的模型及 LoRA 配方。

## 苏祈雪身份实验

测试图按 `sqx1.jpg → sqx2.jpg → sqx3.jpg` 添加。第 1 张是带大耳饰的近景，第 2 张是雨天街景、透明雨伞和手势，第 3 张是白 T、麦克风和比 V。固定种子 42，比对一、二、三张整图参考，再以一、三张脸部裁图作对照。场景有白床闭眼和睁眼近景两组，均要求浅金发，便于把发色变化和五官保真分开观察。用户的原始长中文提示词也单独跑了两种模型的三参考版本。

- **原生 Krea 2 整图参考。** 单图对闭眼、浅金发和白床的服从较好，仍带回大耳饰。加第 2 张后，闭眼图带部分黑发，睁眼图带雨伞。加第 3 张后，闭眼、睁眼图都带回比 V，睁眼图还保留雨伞。三张图在这一种子下未呈现稳定的五官增益。
- **裁脸对照。** 三张裁脸版在本次输出里去掉了雨伞和比 V。睁眼近景的脸部轮廓和眼形仍有漂移，浅金发造型对整体观感影响明显。
- **与 Qwen 的差异。** 现有 Qwen + 苏祈雪 LoRA 在短提示词下一到三参考的脸和画面更稳定，照片质感更柔。用原始长提示词后，Qwen 偏回睁眼近景自拍，带大耳饰和旧衣服。Krea 保住闭眼，但回到了黑发，且带出比 V 和麦克风。
- **判断边界。** 这是固定一个种子的人工目测，适合复现参考串入和场景遵从问题。换角度、多种子、独立留出图的泛化还待验收。Krea 2 是否适合替换现有 Qwen，应看专用 LoRA 是否能改善脸部稳定性，并保留 Krea 的自然拍摄质感和场景改变能力。

前段对话还核对了 `sqx_memory.photos.json`。它将 44 张原图的 SHA-256 指纹映射到日记日期。只改文件名仍能匹配。裁剪或重编码后，微信可以在认出角色本人时按视觉线索搜日记候选。该索引属于微信往事召回，训练数据的图片说明和分组另行准备。[日记索引说明](./history-retrieval-and-debug.md#微信照片和含蓄回忆) · [本机角色相册](../card/suqixue/sqx_loar/) · [照片对照 CSV](../card/suqixue/sqx_loar/_对照表.csv)

## 本机产物和复现注意

- [完整对照图](../.refactor-tmp/krea2-benchmark/results/sqx-reference-final.jpg)
- [Krea 2 对照包](../.refactor-tmp/krea2-benchmark/results/SQX-Krea2-comparison.zip)。59 个条目，经 ZIP 完整性校验通过，包含原图、`sqx-reference-metrics.json`、原始长提示词、实验运行脚本和三份可编辑工作流。
- [Qwen 咖啡馆基线](../.refactor-tmp/krea2-benchmark/results/qwen-baseline.jpg) · [现有训练数据和脚本](../../RP-train/README.md)

`.refactor-tmp/` 在 Git 忽略范围内，切机器前需复制对照包。报告数值以包内 JSON 为准。本机 `compare.py` 保留了早期两参考参数校验。云端副本修复了原生任务的 `generating` 状态轮询，并将原生参数上限放到本轮已验证的三张，ComfyUI 仍限制两张。若从本机脚本复跑，先同步这两处修正。云端 `run-bedroom.sh` 负责串行执行身份测试，`retry-bedroom-comfy.sh` 保存低显存重试，`run-bedroom-crop.sh` 跑裁脸对照。

## 下一段对话从这里开始

1. **先选训练目标和兼容链路。** 目标是苏祈雪专用身份 LoRA。先确认 Krea 2 Raw 或 Turbo 的训练支持、训练器的底模要求、当前推理引擎能加载的 LoRA 键名和目标层。核实在实际 Turbo 推理里，单挂 SQX、单挂通用 Edit，以及需要时叠挂两者的行为。推理 INT8 权重、训练底模和导出格式是三个实际配置点。起始参考是 [Krea 2 Raw](https://huggingface.co/krea/Krea-2-Raw) · [Krea 2 Turbo](https://huggingface.co/krea/Krea-2-Turbo) · [社区编辑训练器](https://github.com/lbouaraba/krea2edit-trainer)。
2. **整理训练集和独立留出。** 本机当前的 44 张相册在 `RP/card/suqixue/sqx_loar/`，已有 Qwen 选图清单可作初始参考。按同场景连拍分组，再划分训练和验证。保留未入训练的清晰正脸、侧角和不同光照照片，尽量给脸与发型、耳饰、衣服和背景提供变化。优先判断少量干净样本是否足够，再决定全量。
3. **先做小样和导出验收。** 跑最小云端 smoke，确认前后向、显存、导出和原生引擎实际命中层。再跑小规模训练，记录训练版本、底模、训练集、caption、rank、检查点和 SHA-256。固定原图、短提示词、种子和画幅，对比 Turbo 底模、通用编辑 LoRA、苏祈雪 LoRA，以及两者组合。用睁眼近景看脸型与五官，白床场景看浅金发、闭眼和动作，另加侧脸与跨场景留出测试。
4. **最后回到本机验收。** 云端筛出候选后，再在 4060 8 GB 上对照 Krea 2 可用量化版本。分别记首张、热机、峰值显存、主机内存和单参考出图速度，并看量化前后脸与场景是否还能成立。通过这些对照后再接 RP-image-center 的正式模型路由。

可直接发给下一段对话：

> 先读 RP 的 `docs/krea2-sqx-lora-handoff.md`。基于已经完成的 Krea 2 三参考、裁脸与 Qwen 2.1 对照，准备训练苏祈雪专用 Krea 2 LoRA。先核实训练框架、Raw/Turbo 底模和 stable-diffusion.cpp 的权重格式支持，整理训练和独立留出样本，再准备最小 smoke 和可复现的验收组。最终目标是在本机 4060 8 GB 上快速生成换发色、角度和场景后仍像苏祈雪的自然照片。
