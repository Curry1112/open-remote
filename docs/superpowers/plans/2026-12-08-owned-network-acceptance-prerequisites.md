# Owned 网络双节点验收前置条件

日期：2026-12-08。对应已批准的 [设计](../specs/2026-12-08-owned-network-join-design.md)与[实现计划 Task 7](2026-12-08-owned-network-join.md)。这是验收环境的可行性记录，不是原生或串流通过记录。

## 当前边界

用户正在个人电脑通过 Apollo + Moonlight + EasyTier 串流。当前电脑仅进行源码修改、纯 Node/Go 测试、临时回环管理服务与 compile-only 检查；没有启动 desktop、诊断、broker/helper/core/setup、真实 TUN 或网络烟测。

现有 `network-core.yml` 使用一个一次性 GitHub-hosted Windows runner，其原生 core/payload/helper/setup 检查只证明各自声明的单节点范围。它不证明两个 Windows 节点的 DHCP 收敛、双向数据可达或真实媒体性能。本片修改后的 Rust、Go 原生路径与受保护部署仍需 fresh CI 证据。

## 两个独立 Windows 系统的要求

同一 Windows 系统上的两个 owned TUN 不能替代双节点：第二个实例看到第一个实例的候选子网时，正确行为是拒绝冲突。为测试绕过该检查会破坏验收意义。

普通两个 GitHub-hosted Windows 作业没有保证可用的共享私网和入站连接；再增加一个普通 hosted 作业也不保证提供可由双方访问的 relay。标准 Windows runner 没有可依赖的嵌套虚拟化合同，不能假设同一 runner 能建立两台 Windows VM。

最小测试环境需要两个可销毁的独立 Windows 系统，以及双方可达的本次测试专用 bootstrap/relay。例如，两台临时 Windows VM 与一台无 TUN 私有 relay 位于同一个测试 VNet，由 hosted orchestrator 通过云管理通道发起检查。实际采用前必须已有授权的测试云或隔离 VM 基础设施；本轮没有配置该环境，也没有创建云资源脚本。

现有 native smoke 的 hosted-only 门槛应保留。若新增隔离 VM harness，需验证 VM/run 的真实身份与可销毁范围，不能仅信任调用者设置的环境变量来放行个人电脑。

## 正确的 DHCP 验收顺序

固定上游 `instance.rs::check_dhcp_ip_conflict` 在远端 route 列表为空时等待；route 列表非空后，才从对端 IPv4 选择子网，或回退至 `10.126.126.0/24`。无 TUN relay 即使没有 IPv4，也可能已经使 route 列表非空。因此，不能把“relay 已在线但节点 A 必须等节点 B 才有地址”写成断言。

应先在节点 A 没有任何可达 peer 时验证 `waiting`、无实际地址与未登记；然后使本次测试 relay/peer 可达，启动节点 B，验证最终两个不同的实际 DHCP 地址与双向数据可达。测试必须独立记录地址就绪和对端可达，不能将其中一项替代另一项。

## 验收与清理证据

- 每次运行使用独立的网络名、随机密钥、relay、payload/data 目录、进程及 Job 身份；不读取个人凭据，不接入生产 relay、个人已有网络或共享公共节点。
- 固定来源 head、补丁和二进制摘要；使用真实受保护载荷、普通用户 broker、高权限 helper、suspended→Job→resume 与实际 LUID/OS 观察。
- 记录 A 等待、两端不同地址、双向数据可达、错误密钥不可达、候选子网冲突先拒绝、NIC 重建/地址变化、状态断流、停止重开与旧代次失效。媒体停止由受控媒体进程验证，不能宣称已完成真实串流。
- 只输出脱敏状态序列与结论，不上传动态密钥、完整 TOML、私有管道内容或含秘密的原生输出。
- 正常、故障与取消均逐一关闭本次 Job/进程；确认本轮 TUN、IP、route 消失及原有网卡、路由、DNS、防火墙配置未被改动；测试云资源在成功或失败后均销毁。
- 缺少环境或证据时标为未验证，不使用模拟状态、静默跳过或单节点通过替代双节点通过。

真实交互 UAC/linked-token 与取消、两台实机的 Apollo/Sunshine + Moonlight 音频键鼠、至少十分钟 1080p60、跨省 direct/relay、RTT/抖动/丢包和操作到画面延迟仍是后续独立验收。当前源码与纯逻辑测试不构成这些项目的通过证据。
