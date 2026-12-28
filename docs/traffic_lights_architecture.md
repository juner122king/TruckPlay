# 交通信号灯与实时倒计时功能开发技术文档

本文档详细记录了 WestPlay 车机系统中 **游戏内交通信号灯状态采集与实时高精度倒计时读秒** 的端到端技术实现方案，涵盖从 SCS Prism3D 引擎逆向分析、内存结构、坐标系换算、IPC 共享内存设计，到车机前端筛选算法与拟真视觉渲染的完整链路。

---

## 一、 系统架构总览

```mermaid
flowchart TD
    subgraph GameProcess["American Truck Simulator / ETS2 进程 (amtrucks.exe / eurotrucks2.exe)"]
        Hook["MinHook 拦截<br/>traffic_semaphore_actor_t::update"]
        ActorMem["Actor 内存结构<br/>(坐标 / 扇区 / 四元数 / 状态)"]
        CtrlMem["Controller 内存结构<br/>(+0xb8: 实时递减秒数 f32)"]
        Plugin["westplay.dll (Crates: westplay-plugin)"]
        
        Hook --> ActorMem
        ActorMem --> CtrlMem
        CtrlMem --> Plugin
    end

    subgraph IPC["跨进程通信 (IPC)"]
        Shm["Windows 共享内存 (CreateFileMappingW)<br/>SemaphoresBlock (环形/双缓冲块)"]
        Plugin -- "每帧更新周围 600m 信号灯" --> Shm
    end

    subgraph HostProcess["WestPlay 宿主进程 (westplay.exe)"]
        Host["Crates: westplay-host<br/>读取共享内存并封装为 LiveState"]
        Shm --> Host
        Host -- "Tauri / WebSocket IPC 广播" --> WebView["车机 WebView"]
    end

    subgraph Frontend["车机界面 (UI / React + MapLibre GL)"]
        Store["Zustand store (useLive.semaphores)"]
        Corridor["行车走廊算法<br/>nearestTrafficLightAhead"]
        MapMarker["地图路口 Marker<br/>(拟真 3 孔灯柱 + 变色读秒框)"]
        Guidance["左上角指引卡<br/>(GuidanceCard 药丸气泡)"]

        WebView --> Store
        Store --> Corridor
        Corridor --> MapMarker
        Corridor --> Guidance
    end
```

---

## 二、 SCS Prism3D 游戏引擎逆向细节

### 1. 更新函数特征码与 Hook 点
* **目标函数**：`traffic_semaphore_actor_t` 的状态更新逻辑（负责每一帧计算灯态变化与已走时间）。
* **机器码 Pattern**：
  ```text
  40 53                         ; push rbx
  48 83 ec 20                   ; sub rsp, 20h
  48 8b 81 00 01 00 00          ; mov rax, [rcx+100h]   <-- [actor + 0x100] = controller 指针
  48 8b d9                      ; mov rbx, rcx          <-- rbx = actor 指针
  48 85 c0                      ; test rax, rax
  74 ??                         ; je short
  48 63 50 70                   ; movsxd rdx, dword ptr [rax+70h] <-- [ctrl + 0x70] = phase
  48 89 7c 24 30                ; mov [rsp+30h], rdi
  0f b6 b9 08 01 00 00          ; movzx edi, byte ptr [rcx+108h]  <-- [actor + 0x108] = state
  83 fa 20                      ; cmp edx, 20h
  ```
* **调用约定**：`extern "system" fn(*mut u8)`，参数 `rcx` 即为指向 `traffic_semaphore_actor_t` 的实例指针。

---

### 2. `traffic_semaphore_actor_t` 关键内存布局

| 偏移 (Offset) | 类型 | 含义 | 说明 |
| :--- | :--- | :--- | :--- |
| **`+0x28`** | `f32` | `x_offset` | 动态瓦片局部坐标 X（米） |
| **`+0x2c`** | `f32` | `y_offset` | 局部高度坐标 Y（米） |
| **`+0x30`** | `f32` | `z_offset` | 局部坐标 Z（米，南北向） |
| **`+0x34`** | `i16` | `sector_x` | 动态 Actor 网格瓦片索引 X |
| **`+0x36`** | `i16` | `sector_z` | 动态 Actor 网格瓦片索引 Z |
| **`+0x38..+0x44`**| `f32[4]` | `(rw, rx, ry, rz)` | 朝向四元数（Quaternion），用于计算偏航角 Yaw |
| **`+0xc0`** | `usize` | `profile_ptr` | 材质/3D外观 PMD 配置指针（**非**时间配置，不可在此读倒计时） |
| **`+0x100`** | `usize` | `ctrl_ptr` | **路口控制器对象指针（Intersection Controller）** |
| **`+0x108`** | `u8` | `state` | **当前信号灯物理灯光状态枚举** |
| **`+0x10c`** | `u32` | `phase_idx` | 当前相位在控制器中的序号 |
| **`+0x118`** | `f32` | `standalone_dur` | 独立信号灯（无控制器时）的持续时间（秒） |
| **`+0x13c`** | `f32` | `standalone_elapsed`| 独立信号灯（无控制器时）的已耗时间（秒） |

---

### 3. 动态 Actor 瓦片坐标转换公式（512.0m 陷阱）

> [!WARNING]
> **切勿混淆大地图静态 Sector 与动态 Actor Grid！**
> * 游戏地图文件（Map Sectors）的瓦片跨度为 `4000.0m`；
> * 但 Prism3D 在内存中为动态 Actor 分配的细分网格尺寸为 **`512.0m`**（来自底层反汇编 `0x46dd2c: mulsd xmm2, xmm11`，常量为 `512.0`）。

如果错误乘以 `4000.0m`，算出的信号灯世界坐标会偏移几十公里，导致车辆周围完全无法匹配任何红绿灯。正确世界坐标计算公式如下：

$$\text{world\_x} = \text{sector\_x} \times 512.0 + \text{x\_offset}$$
$$\text{world\_z} = \text{sector\_z} \times 512.0 + \text{z\_offset}$$

---

### 4. 控制器 Controller 倒计时高精度读取机制

通过对控制器更新函数反汇编（RVA `0x1300c20`），游戏引擎内部每一帧用 `delta_time` 递减倒计时的关键汇编代码如下：

```asm
0x7ff60df90d97: movss dword ptr [rdi + 0xb8], xmm0   ; 切换新相位时写入初始总秒数
...
0x7ff60df90daa: movss xmm1, dword ptr [rdi + 0xb8]   ; 读取当前剩余秒数
0x7ff60df90db2: xorps xmm3, xmm3
0x7ff60df90db5: subss xmm1, xmm6                     ; xmm1 -= delta_time
0x7ff60df90dbc: movss dword ptr [rdi + 0xb8], xmm1   ; 写回剩余秒数
0x7ff60df90dc4: jae   0x7ff60df90e4c                 ; 若仍 >= 0 则继续
; 若 xmm1 < 0 则切换下一相位，并从 +0x80..+0x98 读取微秒转换写入
```

因此，控制器的内存布局为：
* **`[ctrl_ptr + 0xb8]`（`f32`）**：**当前相位实时的剩余秒数（Countdown in seconds）**，每帧递减。
* **`[ctrl_ptr + 0x70]`（`u32`）**：当前控制器运行的相位状态掩码（`8=绿, 1=黄, 2=红, 4=红黄`）。
* **`[ctrl_ptr + 0x80]`（`u64`）**：相位 `8`（绿灯）总时长（微秒，$\div 10^6$ 得到秒）。
* **`[ctrl_ptr + 0x88]`（`u64`）**：相位 `1`（黄灯）总时长（微秒）。
* **`[ctrl_ptr + 0x90]`（`u64`）**：相位 `2`（红灯）总时长（微秒）。
* **`[ctrl_ptr + 0x98]`（`u64`）**：相位 `4`（红+黄灯）总时长（微秒）。
* **`[ctrl_ptr + 0xa0]`（`u64`）**：红绿灯完整循环周期总时长（微秒）。

此外，插件还会安全读取 `[actor + 0xc0] -> +0x38`（`tr_semaphore_model_u::model_desc`，指向 C 字符串的 `prism::string_t`）：
* 忽略 `ctrl_ptr == NULL` 的独立道闸/栏杆以及模型路径属于铁路道口、收费站、活动桥、栏杆的 actor；
* 将保护左转专用灯（`us_left_turn`、`us_left_single`、`us_cross_triple_turn`、`us_cross_left_column`、`left_turn`、`turn_left`、`arrow_left`）标记为 `kind = 1`；
* 将保护右转专用灯（`us_right_turn`、`us_right_single`、`right_turn`、`turn_right`、`arrow_right`）标记为 `kind = 2`；
* 其余常规信号灯（含实际绑定直行相位的悬臂左侧/右侧灯 `us_left_light`、`us_right_light` 与欧卡路侧灯杆 `city_left_*` / `city_right_*`）为 `kind = 0`。

---

### 5. 信号灯状态枚举编码（SCS 欧洲时序）

SCS Prism3D 采用典型的欧洲时序循环：**黄 $\to$ 红 $\to$ 红黄 $\to$ 绿 $\to$ 黄**：

| `actor + 0x108` 原始值 | 对应灯光 | UI CSS 样式类名 | 颜色视觉 |
| :---: | :---: | :---: | :---: |
| **`0`** | **黄灯 (Yellow / Amber)** | `.traffic-yellow` | 金黄 (#ff9f0a) |
| **`1`** | **红灯 (Red)** | `.traffic-red` | 鲜红 (#ff3b30) |
| **`2`** | **红+黄灯 (Red + Amber)** | `.traffic-red-amber` | 红黄过渡态 |
| **`3`** | **绿灯 (Green)** | `.traffic-green` | 翠绿 (#34c759) |
| **`4` / 其它** | 熄灭 / 故障 / 未激活 | `.traffic-off` | 暗灰 |

---

## 三、 IPC 共享内存设计

### 1. 结构体定义 ([`crates/shared/src/lib.rs`](crates/shared/src/lib.rs))
```rust
pub const SEMAPHORES_MAX: usize = 32;
pub const SEMAPHORE_KIND_STANDARD: u8 = 0;
pub const SEMAPHORE_KIND_LEFT_TURN: u8 = 1;
pub const SEMAPHORE_KIND_RIGHT_TURN: u8 = 2;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Semaphore {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub heading: f32,
    pub state: u8,
    pub kind: u8,       // 0 = 标准信号灯, 1 = 保护左转专用灯, 2 = 保护右转专用灯
    pub countdown: f32, // 当前剩余秒数 (f32)
    pub duration: f32,  // 当前相位总时长 (f32)
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct SemaphoresBlock {
    pub frame: u64,
    pub count: u32,
    pub semaphores: [Semaphore; SEMAPHORES_MAX],
}
```

### 2. 距离排序与广播周期
* 每一帧卡车位置更新时，插件会筛选距离卡车 `600m` 以内的所有处于工作状态（`state <= 3`）的信号灯。
* 按物理距离从小到大排序（最近的排在数组前面），取前 32 个写入共享内存通道。
* 超过 180 帧（约 3 秒）未被游戏引擎调用的 Actor 会自动从 `TRACKED` 缓存中剔除（例如车辆驶离该区域）。

---

## 四、 车机前端处理与渲染算法

### 1. 核心需求：单路口多方向分相展示（左转 / 直行 / 右转）
一个标准十字路口通常存在 4~8 组灯杆（本向直行、本向左转专用、对向车道、横向支路）。
**交互原则**：仅锁定即将到达的**当前驶入路口**（全图保持 1 枚复合 Marker，屏蔽横向支路与对向灯），但在该路口内部按真实存在的独立方向信号（`left` / `straight` / `right`）分别展示拟真三孔灯箱、方向箭头与实时倒计时，避免单灯掩盖分相读秒。

---

### 2. 朝向对齐与多方向分相聚类算法 ([`semaphores.ts`](ui/src/shared/semaphores.ts), [`trafficLightData.ts`](ui/src/cabin/maps/trafficLightData.ts))
利用卡车航向角或导航路线驶入段切向 `(ux, uz)` 以及信号灯朝向 `heading`（0..1 圈，0 为朝北 `-z`，向西 `-x` 递增），还原信号灯朝向向量 `(sx, sz)` 并计算夹角点积 `dot = ux * sx + uz * sz`：

* **朝向过滤与分层**：
  * 直接剔除横向垂直及 45° 斜交支路灯（`|dot| < 0.75`）；
  * 优先选取与来向同向的信号灯（`dot >= 0.75`，覆盖美卡远端灯与欧卡大陆灯），避免美卡 T 字路口错抓近端反向对向灯或横向支路灯；仅当路口无同向灯时回退 180° 反向灯（兼容欧卡英国左舵 `_uk` 预制件）。
* **几何走廊、停车线射线与转弯远端灯投影**：
  * 导航模式前向范围 `-5m..350m`，自由驾驶 `-5m..220m`（侧向锥斜率 `0.60`，兼容宽路口停车线外侧直行灯）；侧向容差扩展至 `22m` 以覆盖美式多车道宽路口远端路肩灯柱，路口纵深容差 `85m` 以覆盖 20m 中央隔离带高速十字路口；
  * 当导航路线在路口顶点发生明显转向（> 35°）时，允许沿驶入段延伸最多 `58m` 捕获对侧远端同向信号灯；当车辆已越过入口节点停在停车线等待转向时，额外以车头朝向射线（最远 `72m`）捕获正前方远端灯柱，避免丢失本向灯后错抓出口横街直行灯。
* **多方向分相聚类 (`selectIntersectionLights`)**：
  * 先以最近候选锚定本向驶入方向，仅在同一驶入方向（`dot >= 0.75`）且距离在 `minDist + 40m` 内的信号灯之间聚类；
  * 按 `kind`（`left` / `straight` / `right`）分别择优选出每个真实存在的方向信号（优先精对齐 `align >= 0.90`，再按 `dist + lateral * 0.25` 排序），自左向右输出 `1..3` 个信号槽位；
  * 同时保留 `primary`（结合路线转向意图或左右转向灯匹配的主信号），供 3D 仪表停止线着色与红灯刹车提醒 (`evaluateRedLightBrakeHint`) 使用。

---

### 3. UI 视觉规范（拟真三孔灯箱并排 · 极简等权）

```
  多相位路口（如左转 + 直行）：           单相位通用路口：
  ┌──────────┬──────────┐              ┌──────────┐
  │ ┌─┐  ←   │ ┌─┐  ↑   │              │ ┌─┐      │
  │ │●│      │ │○│      │              │ │●│  41  │
  │ │○│  55  │ │○│  41  │              │ │○│      │
  │ │○│      │ │●│      │              │ │○│      │
  │ └─┘      │ └─┘      │              │ └─┘      │
  └──────────┴──────────┘              └──────────┘
```

1. **拟真三孔灯箱并排**：每个方向格均包含独立红/黄/绿三孔灯箱、方向箭头（分相或专用转向灯时显示；单相位通用路口省略箭头）与等宽粗体读秒；所有存在方向等权显示，不显示进度条与米数距离，仅各自独立触发 `≤3s` 紧迫脉冲。
2. **全量界面同步**：
   * 地图路口复合 Marker（`trafficLights.ts`）：单路口 1 枚复合 Marker，锚定同向灯组几何中心；
   * 全屏地图左上角 HUD（`NavGuidancePanel.tsx` `.nav-alerts-row` / `MapView.tsx` `.free-drive-alerts`）；
   * 仪表盘指引卡紧凑版（`GuidanceCard.tsx` + `TrafficLightPill.tsx`）；
   * 独立 Cluster 3D 仪表（`AssistCanvas.tsx`）：多相位路口以横臂龙门并排渲染各方向三孔灯箱、方向箭头与读秒。

---

## 五、 调试与排错指南 (Cheat Sheet)

### 1. 现象：读秒全为 0（`countdown = 0.0`）
* **排查步骤**：
  1. 检查是否从 `actor + 0xc0` 读取了时间数组：`+0xc0` 是 3D 材质 PMD 对象，不是控制器。
  2. 检查 `actor + 0x100`（控制器指针）是否有效。
  3. 控制器实时秒数必须直接读取 `*(float*)(ctrl_ptr + 0xb8)`。

### 2. 现象：车机地图上满屏红黄灯
* **排查步骤**：
  * 检查 `ui/src/cabin/maps/trafficLights.ts` 中的 `syncTrafficLights` 是否调用了 `nearestTrafficLightAhead`，并确认是否执行了 `removeUnused(pool, 1)`（确保只激活 `markers[0]`，移除其余所有标记）。

### 3. 现象：红绿灯颜色搞反
* **对照表**：
  * `state = 0` $\to$ 黄色
  * `state = 1` $\to$ 红色
  * `state = 2` $\to$ 红黄
  * `state = 3` $\to$ 绿色

### 4. 现象：编译提示 `libresource.a: 进程无法访问 (os error 32)`
* **原因**：`westplay.exe` 正在后台运行。
* **解决**：日常开发测试只需执行 `cargo check -p westplay-plugin` 与 `python tools/build_plugin.py`。只有构建完整安装包时才需退出 `westplay.exe`。

---

## 六、 关键代码速查索引

* **游戏端 Hook & 内存提取**：`crates/plugin/src/semaphores.rs`
* **跨进程共享内存定义**：`crates/shared/src/lib.rs`
* **地图单信号灯过滤与 DOM 挂载**：`ui/src/cabin/maps/trafficLights.ts`
* **视觉样式定义**：`ui/src/cabin/maps/maps.css`
* **自动化单测**：`ui/src/cabin/maps/trafficLights.test.ts`
