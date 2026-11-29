# 高考数学知识地图草案（knowledge-map-draft）

- 来源文档：`documents/高考数学真题考点与高频考点分析.docx`（2024—2026 高考数学真题分类汇编，12 专题 · 454 题 · 1068 题次 · 421 个去重考点）
- 生成日期：2026-11-28；状态：**草案，待用户/教师确认**
- 规模：80 个知识点节点，80 条边；机器可读版本见同目录 `knowledge-map-draft.json`

## 1. 文档结构摘要

原文档共六部分：一、统计口径（每题每考点计 1 次，语义等价写法已归一化，如「充要条件」并入「充分条件与必要条件」）；二、高频考点总览（前 25 名）；三、421 个去重考点频次总表；四、分专题高频考点（12 个专题各列前 8）；五、454 题逐题考点清单；六、结论与使用建议。

12 个专题即本知识地图的 12 个模块；节点考频数字取自文档「出现次数」（题次）。

## 2. 分层知识地图（模块 → 知识点）

### 01 集合、逻辑用语与复数（5 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `sufficient-necessary` | 充分条件与必要条件 | 23 | 充要条件判断，全部考点中频次第一（23 题次） |
| `new-definition-reading` | 新定义理解 | 23 | 读懂题目自定义的新概念/新运算并迁移应用，跨专题通用能力（23 题次） |
| `set-operations` | 集合的交并补运算 | 7 | 交集、并集、补集混合运算，高考第1题常客 |
| `set-universe-complement` | 全集与补集 | 6 | 全集语境下的补集求解 |
| `complex-arithmetic` | 复数四则运算 | 5 | 复数加减乘除与乘方，除法为最高频形式 |

### 02 平面向量（5 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `vector-dot-product` | 向量数量积公式 | 9 | 数量积定义、坐标运算与夹角 |
| `vector-parallel-condition` | 向量平行的坐标条件 | 6 | 共线向量坐标判据 |
| `vector-basic-theorem` | 平面向量基本定理 | 4 | 用基底表示平面内任意向量 |
| `vector-modulus` | 向量模的计算 | 4 | 模长公式与模的平方即数量积 |
| `vector-perp-condition` | 向量垂直的坐标条件 | 4 | 垂直向量数量积为零的坐标判据 |

### 03 三角函数与解三角形（9 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `triangle-area` | 三角形面积公式 | 15 | S=½ab sin C，跨专题高频（15 题次） |
| `sine-rule` | 正弦定理 | 13 | 解三角形核心工具（13 题次） |
| `trig-period` | 三角函数最小正周期 | 12 | y=A sin(ωx+φ) 的周期公式 |
| `cosine-rule` | 余弦定理 | 11 | 解三角形核心工具（11 题次） |
| `trig-same-angle` | 同角三角函数基本关系 | 7 | sin²+cos²=1 及商数关系 |
| `trig-double-angle` | 二倍角公式 | 6 | 二倍角正弦余弦公式及降幂变形 |
| `trig-extremum` | 三角函数最值 | 5 | 三角函数在区间上的最值与值域 |
| `trig-aux-angle` | 辅助角公式 | 4 | a sin x + b cos x 合一变形 |
| `trig-sum-diff` | 两角和与差的三角公式 | 1 | 和差角公式（含正弦余弦正切） |

### 04 数列（6 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `arith-seq-sum` | 等差数列前 n 项和 | 11 | Sn 公式及性质应用（11 题次） |
| `geom-seq-def` | 等比数列及其通项 | 11 | 等比数列定义与通项（11 题次） |
| `arith-seq-def` | 等差数列及其通项 | 8 | 等差数列定义、通项与等差中项 |
| `geom-seq-sum` | 等比数列前 n 项和 | 6 | Sn 公式与公比讨论 |
| `seq-sn-an` | 前 n 项和与通项的关系 | 3 | an=Sn−Sn−1 的转化 |
| `seq-summation` | 数列求和方法 | 3 | 裂项、错位相减、分组求和 |

### 05 直线与圆（3 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `point-line-distance` | 点到直线的距离公式 | 12 | 距离公式，解析几何通用工具（12 题次） |
| `circle-chord-length` | 圆的弦长公式 | 6 | 垂径定理与弦长计算 |
| `circle-equation` | 圆的方程 | 4 | 标准方程与一般方程 |

### 06 不等式（5 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `ineq-always-holds` | 不等式恒成立问题 | 10 | 恒成立求参数范围（10 题次） |
| `ineq-proof` | 不等式证明 | 8 | 作差/作商/放缩/构造函数证明 |
| `ineq-amgm` | 基本不等式求最值 | 7 | 均值不等式求最值（注意一正二定三相等） |
| `ineq-solution-set` | 不等式解集 | 6 | 各类不等式解集的区间表示 |
| `ineq-quadratic` | 一元二次不等式解法 | 5 | 结合二次函数图像求解集 |

### 07 函数（11 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `func-even` | 偶函数 | 18 | 偶函数定义与图像对称性（18 题次） |
| `param-range` | 参数范围问题 | 17 | 含参问题求参数取值范围（17 题次，跨专题题型） |
| `func-monotonicity` | 函数单调性 | 15 | 单调性判断、证明与应用（15 题次） |
| `func-zero` | 函数零点 | 15 | 零点存在性定理与零点个数（15 题次） |
| `func-extremum-problem` | 最值问题 | 15 | 跨专题通用最值求解意识（15 题次） |
| `func-piecewise` | 分段函数 | 9 | 分段函数求值、图像与性质 |
| `func-graph-intersect` | 函数图像交点 | 9 | 两图像交点与方程根的转化 |
| `func-extremum` | 函数最值 | 7 | 函数在区间上的最值问题 |
| `func-odd` | 奇函数 | 6 | 奇函数定义与图像对称性 |
| `func-graph` | 函数图像识别与变换 | 5 | 图像平移对称变换与识图 |
| `func-domain-range` | 函数定义域与值域 | 2 | 求定义域与值域的基本方法 |

### 08 导数及其应用（8 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `deriv-param-discussion` | 含参导数问题 | 17 | 含参单调性/极值讨论 |
| `deriv-monotonicity` | 利用导数研究单调性 | 15 | 导数符号与单调区间 |
| `deriv-extremum` | 函数极值与极值点 | 15 | 极值点判定与求解（15 题次） |
| `tangent-line` | 切线方程 | 12 | 过点/在某点处切线方程（12 题次） |
| `deriv-ineq-proof` | 利用导数证明不等式 | 8 | 构造函数利用单调性证明不等式 |
| `deriv-maxmin` | 利用导数求最值 | 7 | 闭区间上最值的导数方法 |
| `deriv-geom-meaning` | 导数的几何意义 | 5 | 导数即切线斜率 |
| `deriv-computation` | 导数的计算 | 2 | 基本初等函数求导与四则/复合法则 |

### 09 圆锥曲线（7 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `ellipse-eccentricity` | 椭圆离心率 | 13 | e=c/a 求解与范围（13 题次） |
| `hyperbola-eccentricity` | 双曲线离心率 | 9 | e=c/a>1 的求解（9 题次） |
| `line-conic-intersect` | 直线与圆锥曲线相交 | 8 | 联立消元、弦长、中点弦问题 |
| `ellipse-standard` | 椭圆标准方程 | 6 | 椭圆定义与标准方程 |
| `parabola-def` | 抛物线的定义 | 4 | 到焦点与准线等距 |
| `parabola-focus-directrix` | 抛物线的焦点与准线 | 4 | 焦点坐标、准线方程与焦半径 |
| `hyperbola-standard` | 双曲线标准方程 | 2 | 双曲线定义与标准方程 |

### 10 计数原理（4 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `binomial-theorem` | 二项式定理通项公式 | 9 | 通项公式求特定项（9 题次） |
| `counting-principles` | 分类加法与分步乘法计数原理 | 4 | 两个计数原理 |
| `permutation` | 排列数公式 | 4 | 排列与排列数 |
| `combination` | 组合数公式 | 3 | 组合与组合数 |

### 11 统计与概率（9 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `classical-probability` | 古典概型概率 | 18 | 等可能事件概率（18 题次，概率第一高频） |
| `math-expectation` | 数学期望 | 8 | 期望计算与性质（8 题次） |
| `mean-statistics` | 平均数与方差 | 8 | 样本均值、方差与标准差 |
| `conditional-probability` | 条件概率 | 5 | P(B|A) 的计算 |
| `correlation-regression` | 相关系数与回归方程 | 5 | 散点图、相关系数与线性回归 |
| `distribution-list` | 离散型随机变量分布列 | 4 | 分布列的列写与性质 |
| `independent-events` | 相互独立事件 | 3 | 独立性判断与乘法公式 |
| `independent-repeated-trials` | 独立重复试验与二项分布 | 3 | n 次独立重复试验与二项分布 |
| `contingency-independence` | 列联表与独立性检验 | 2 | 2×2 列联表与卡方检验 |

### 12 立体几何与空间向量（8 个知识点）

| key | 中文名 | 考频(题次) | 说明 |
|---|---|---|---|
| `dihedral-angle` | 二面角 | 13 | 二面角的平面角作法与计算（13 题次，立几第一高频） |
| `line-plane-perp` | 线面垂直的判定 | 10 | 判定定理与性质定理（10 题次） |
| `line-plane-parallel` | 线面平行的判定 | 9 | 判定定理与性质定理（9 题次） |
| `line-plane-angle` | 直线与平面所成角 | 7 | 线面角的定义与计算 |
| `pyramid-volume` | 棱锥体积公式 | 6 | V=⅓Sh，常与其他知识综合 |
| `skew-line-angle` | 异面直线所成角 | 3 | 平移法求异面直线角 |
| `point-plane-distance` | 点到平面的距离 | 2 | 等体积法或向量法求点面距 |
| `space-vector` | 空间向量及其应用 | 2 | 建系用向量法解立体几何 |

## 3. 边表（前置 / 相关关系）

约定：`prerequisite` 表示「学 dst 需先学 src」；`related` 表示高频同考/方法互通。权重 w∈[0,1]，依据见「依据」列；所有权重均为**建议初值，待教师确认**。

| src | dst | weight | 类型 | 依据 |
|---|---|---|---|---|
| `deriv-geom-meaning` | `tangent-line` | 0.95 | prerequisite | 切线方程=导数几何意义的直接应用，专题08 最高频（12 题次） |
| `func-monotonicity` | `func-extremum` | 0.9 | prerequisite | 单调性是求最值的根本依据，文档中两者高频同现（15/7） |
| `func-monotonicity` | `deriv-monotonicity` | 0.9 | prerequisite | 导数法是单调性定义的升级，教材编排严格前后相续 |
| `deriv-computation` | `deriv-geom-meaning` | 0.9 | prerequisite | 会求导才谈得上用导数几何意义 |
| `deriv-computation` | `deriv-monotonicity` | 0.9 | prerequisite | 求导是利用导数研究单调性的第一步 |
| `deriv-monotonicity` | `deriv-extremum` | 0.9 | prerequisite | 极值点判定依赖单调性变号，文档中两者在专题08 分列 2/5 位 |
| `arith-seq-def` | `arith-seq-sum` | 0.9 | prerequisite | 通项是求和公式推导与应用的直接前提 |
| `geom-seq-def` | `geom-seq-sum` | 0.9 | prerequisite | 同上，等比体系 |
| `ellipse-standard` | `ellipse-eccentricity` | 0.9 | prerequisite | 离心率 e=c/a 依赖标准方程中的 a,b,c，专题09 前两位 |
| `hyperbola-standard` | `hyperbola-eccentricity` | 0.9 | prerequisite | 同上 |
| `parabola-def` | `parabola-focus-directrix` | 0.9 | prerequisite | 定义本身即焦点-准线等距 |
| `counting-principles` | `permutation` | 0.9 | prerequisite | 分步乘法是排列数公式的推导依据 |
| `counting-principles` | `combination` | 0.9 | prerequisite | 同上 |
| `distribution-list` | `math-expectation` | 0.9 | prerequisite | 期望定义在分布列之上，专题11 第 2/5 位高频组合 |
| `func-domain-range` | `func-monotonicity` | 0.85 | prerequisite | 定义域是研究一切函数性质的前提；单调性判断必先明确区间 |
| `deriv-extremum` | `deriv-maxmin` | 0.85 | prerequisite | 最值=极值与端点值比较 |
| `deriv-monotonicity` | `deriv-ineq-proof` | 0.85 | prerequisite | 构造函数证不等式的核心工具就是单调性 |
| `trig-sum-diff` | `trig-double-angle` | 0.85 | prerequisite | 倍角公式是和角公式的特例推导 |
| `trig-sum-diff` | `trig-aux-angle` | 0.85 | prerequisite | 辅助角公式由和差角公式逆用得到 |
| `trig-aux-angle` | `trig-extremum` | 0.85 | prerequisite | 合一变形后方能用正弦有界性求最值 |
| `point-line-distance` | `circle-chord-length` | 0.85 | prerequisite | 弦长=2√(r²−d²)，d 即点线距离，专题05 前两位高频组合 |
| `ellipse-standard` | `line-conic-intersect` | 0.85 | prerequisite | 直线与椭圆相交（8 题次）必先有椭圆方程 |
| `ineq-quadratic` | `ineq-solution-set` | 0.85 | prerequisite | 一元二次不等式是解集表示的主要训练载体 |
| `combination` | `binomial-theorem` | 0.85 | prerequisite | 二项式系数即组合数 |
| `counting-principles` | `classical-probability` | 0.85 | prerequisite | 古典概型计数依赖排列组合，专题10/11 交叉高频 |
| `independent-events` | `independent-repeated-trials` | 0.85 | prerequisite | n 次独立重复试验是相互独立事件的直接推广 |
| `line-plane-perp` | `dihedral-angle` | 0.85 | prerequisite | 作二面角的平面角依赖线面垂直，专题12 前两位（13/10） |
| `vector-dot-product` | `vector-perp-condition` | 0.85 | prerequisite | 垂直判据=数量积为零的坐标化 |
| `set-universe-complement` | `set-operations` | 0.85 | prerequisite | 补集是交并补混合运算的组成部分，专题01 高频组合 |
| `deriv-param-discussion` | `deriv-monotonicity` | 0.8 | prerequisite | 含参讨论本质仍是单调性分析 |
| `trig-same-angle` | `trig-double-angle` | 0.8 | prerequisite | 同角关系是一切三角恒等变换的基础 |
| `line-plane-perp` | `line-plane-angle` | 0.8 | prerequisite | 线面角的定义依赖垂线（射影） |
| `circle-equation` | `circle-chord-length` | 0.75 | prerequisite | 弦长问题需先确定圆的半径与圆心 |
| `vector-dot-product` | `space-vector` | 0.75 | prerequisite | 空间向量运算是平面向量的直接推广 |
| `arith-seq-sum` | `seq-summation` | 0.7 | prerequisite | 特殊数列求和先掌握等差等比求和 |
| `geom-seq-sum` | `seq-summation` | 0.7 | prerequisite | 错位相减法的模板就是等比求和推导 |
| `classical-probability` | `conditional-probability` | 0.7 | prerequisite | 条件概率以古典概型计算为基础 |
| `vector-basic-theorem` | `vector-dot-product` | 0.7 | prerequisite | 基底表示是数量积运算的前提 |
| `ineq-solution-set` | `ineq-always-holds` | 0.6 | prerequisite | 理解解集结构是讨论恒成立的前提 |
| `mean-statistics` | `correlation-regression` | 0.6 | prerequisite | 回归系数公式以均值为中心 |
| `trig-same-angle` | `sine-rule` | 0.5 | prerequisite | 三角恒等变换是解三角形的计算基础 |
| `func-zero` | `func-graph-intersect` | 0.85 | related | 零点个数问题常转化为两图像交点，文档中两者均 15/9 高频 |
| `sine-rule` | `triangle-area` | 0.85 | related | S=½ab sin C 与正弦定理天然同用，文档面积公式 15 题次跨专题 |
| `cosine-rule` | `sine-rule` | 0.85 | related | 解三角形双工具，几乎所有解三角形题二选一或联用 |
| `space-vector` | `dihedral-angle` | 0.85 | related | 向量法求二面角是当前高考主流解法 |
| `func-even` | `func-odd` | 0.8 | related | 奇偶性成对教学、图像对称性互为对照，常同题考查 |
| `ineq-always-holds` | `deriv-param-discussion` | 0.8 | related | 恒成立求参数范围是导数解答题标准设问（专题08 高频组合） |
| `ineq-proof` | `deriv-ineq-proof` | 0.8 | related | 不等式证明在导数专题内高频重现（专题08 第 4 位，6 次） |
| `cosine-rule` | `triangle-area` | 0.8 | related | 已知三边求面积：余弦定理求角再代入面积公式 |
| `ellipse-eccentricity` | `hyperbola-eccentricity` | 0.8 | related | 两类离心率题型方法互通，常交替考查（13/9 题次） |
| `ineq-amgm` | `func-extremum-problem` | 0.8 | related | 基本不等式是最值问题两大非导数工具之一 |
| `permutation` | `combination` | 0.8 | related | 组合数由排列数除以阶乘得到 |
| `line-plane-parallel` | `line-plane-perp` | 0.8 | related | 平行与垂直判定是立几证明双主线，常同题递进设问 |
| `space-vector` | `point-plane-distance` | 0.8 | related | 点面距向量公式 |
| `vector-dot-product` | `vector-modulus` | 0.8 | related | |a|²=a·a，模与数量积互算 |
| `param-range` | `deriv-param-discussion` | 0.75 | related | 参数范围题型（17 题次）在导数板块最常落地 |
| `conditional-probability` | `independent-events` | 0.75 | related | 独立性用条件概率定义，常同题 |
| `func-piecewise` | `func-zero` | 0.7 | related | 分段函数求零点/交点是高频题型组合 |
| `arith-seq-def` | `geom-seq-def` | 0.7 | related | 两类基本数列对照教学，常同卷分别设题 |
| `ineq-amgm` | `ineq-always-holds` | 0.7 | related | 恒成立问题常化归为基本不等式求最值 |
| `independent-repeated-trials` | `distribution-list` | 0.7 | related | 二项分布是最重要的分布列模型 |
| `line-plane-angle` | `dihedral-angle` | 0.7 | related | 向量法中两类角计算流程一致 |
| `pyramid-volume` | `point-plane-distance` | 0.7 | related | 等体积法求点面距以棱锥体积为工具 |
| `func-graph` | `func-zero` | 0.6 | related | 识图能力支撑零点判断 |
| `trig-period` | `trig-extremum` | 0.6 | related | y=A sin(ωx+φ) 性质题同时考周期与最值 |
| `seq-sn-an` | `arith-seq-def` | 0.6 | related | Sn 求 an 是判断数列类型的常用入口 |
| `point-line-distance` | `line-conic-intersect` | 0.6 | related | 解析几何解答题距离工具通用 |
| `func-monotonicity` | `ineq-proof` | 0.6 | related | 单调性是不等式证明与大小比较的核心方法 |
| `skew-line-angle` | `line-plane-angle` | 0.6 | related | 空间角三类问题方法互通 |
| `vector-parallel-condition` | `vector-dot-product` | 0.6 | related | 平行/垂直坐标条件是向量数量积应用的姊妹题型，常同题出现（专题02 实例） |
| `new-definition-reading` | `func-zero` | 0.5 | related | 新定义题常以函数零点/性质为载体（专题01 考点02-11 等实例） |
| `triangle-area` | `func-extremum-problem` | 0.5 | related | 面积最值是「最值问题」高频载体（专题05 三角形面积最值） |
| `ineq-quadratic` | `set-operations` | 0.5 | related | 高考第 1 题常把不等式解集与集合运算组合（专题01 实例） |
| `mean-statistics` | `math-expectation` | 0.5 | related | 样本均值与期望概念呼应 |
| `correlation-regression` | `contingency-independence` | 0.5 | related | 同为统计案例板块，解答题二选一常考 |
| `sufficient-necessary` | `new-definition-reading` | 0.5 | related | 逻辑语言能力是读新定义题的基础，两者并列 23 题次榜首 |
| `seq-sn-an` | `seq-summation` | 0.5 | related | 由 Sn 求 an 后常接裂项/错位求和 |
| `trig-aux-angle` | `sine-rule` | 0.4 | related | 辅助角变形在解三角形化简中常用 |
| `contingency-independence` | `classical-probability` | 0.4 | related | 独立性检验与概率统计解答题同属专题11 稳定高频板块 |
| `complex-arithmetic` | `set-operations` | 0.3 | related | 同为专题01 送分题位置，知识上弱相关 |

权重取值启发式：0.9–0.95 = 严格定义依赖（不求导无法谈切线斜率）；0.8–0.89 = 教材编排强前置或高频固定组合；0.6–0.79 = 方法互通/常同题；0.3–0.59 = 弱相关/同板块呼应。注意按 spec「相关度定义」，边距离 d=1/w，权重越高路径越短，前置与高频组合故取高值。

## 4. 从 euclid-site 借鉴的知识组织要点

参考 `/Users/mars/jobs/hypatia/euclid-site`（欧几里得《几何原本》Heath 版 465 命题依赖图）：

1. **稳定的业务 key 体系**：`Euclid.Heath.<卷>.<命题号>` 层级式 key（如 `Euclid.Heath.I.47`），key 本身编码分类层级，可直接排序、可按前缀过滤。本草案用 kebab-case 短 key，模块信息放 meta——若用户喜欢欧几里得风格，可改为 `gaokao.<topicNo>.<slug>` 形式（见待确认问题）。
2. **有向依赖边的显式语义**：euclid-site 的边 A→B 表示「A 引用/依赖 B」，从证明文本的方括号引用标注中机械提取，置信度高且**每条边都有出处**。本草案模仿这一点为每条边写了「依据」，但依据是策展判断而非机械提取——这是与 euclid-site 的本质差距，建议后续从逐题考点共现数据中机械提取 related 边（见第 6 节）。
3. **uses / used-by 双方向导航**：euclid-site 每个节点页同时列出「依赖于谁」与「被谁依赖」，索引图节点半径按度数放大——学习地图里「被依赖多」的节点即枢纽知识（本草案中如 `deriv-monotonicity`、`line-plane-perp`），适合作为地图上的大城/关键节点。
4. **按卷(book)着色 + 顶层力导向总图 + 每命题一个详情页**的双层结构：总图看结构、详情页看内容。对应到本项目即 Phaser 地图层 + 知识点详情面板。
5. **数据来源与噪声如实标注**：euclid-site 每个恢复页面都带 provenance 说明（scan OCR / Fitzpatrick 兜底），图例写明「边提取自 proof-text citations」。本草案在 JSON 的每条边 meta 里放了 `provenance` 字段沿用此传统。
6. **构建清单(manifest)习惯**：euclid-site 用 build-manifest.json 记录产物统计与已知缺陷。建议本项目导入器也产出类似 manifest（节点/边数量、被排除考点清单）。

## 5. 覆盖性说明

- 文档前 25 高频考点（表 1）**全部覆盖**；分专题前 8 考点基本全部收录。
- 为控制规模（80 节点），以下文档考点被合并或舍弃：低频长尾（出现 1–2 次的 263 个考点，如「圆台体积」「半角公式」）未单列；部分低频基础点并入上位节点说明（如「复数模的计算」并入 `complex-arithmetic` 学习范围、「两角和差公式」保留为 `trig-sum-diff` 单节点）。
- 完整 421 行频次表已提取到 `/tmp/gaokao_freq.json` 中间产物，后续导入器如需扩节点可直接复用解析管线（脚本见本文件 git 历史或重跑：解压 docx 解析 word/document.xml 的 w:tbl）。

## 6. 待用户确认的问题

1. **边权重取值**：当前权重是按启发式拍脑袋的初值（依据已逐条写明）。是否接受？还是希望改成统一默认（如前置 0.8/相关 0.5）再由教师逐条调整？
2. **key 命名风格**：当前 kebab-case 短 key（`deriv-monotonicity`）。是否改用 euclid 风格的层级 key（`gaokao.08.deriv-monotonicity`）以便按专题前缀排序过滤？
3. **节点粒度**：80 节点是否合适？若要更细（如把「裂项求和」「错位相减」从 `seq-summation` 拆出）或更粗（合并复数系列为单节点），请给方向。
4. **被舍弃的长尾考点**（出现 1–2 次的 263 个）：确认不建节点，还是以低权重建为「边缘节点」挂在相应模块？
5. **related 边是否改为机械提取**：文档第五节有 454 题的逐题考点共现数据，可用「同题共现次数」机械计算 related 边权重（如共现率归一化），替代当前的手工策展。要不要在后续任务中做？
6. **「新定义理解」「参数范围」「最值问题」这类跨专题题型能力**：当前作为普通节点放在 `functions` 模块，但它们是横向能力而非学科知识。是否接受，还是单独建「数学思想方法」虚拟模块？
7. **前置边方向语义确认**：本草案 `prerequisite` 边 src→dst 表示「src 是 dst 的前置」（学 dst 先学 src），与 euclid-site「A→B = A 依赖 B」方向相反。数据库导入前需统一约定——建议保持本草案方向（依赖方向 = 学习顺序方向），请确认。

---

## 7. 第二批资料增补（2026-11-29，agent 整理）

本批处理 `documents/references/` 下其余 169 个文件（第一批只处理了 `高考数学真题考点与高频考点分析.docx`）。
图谱规模从 **80 节点 / 80 边** 扩至 **148 节点 / 259 边**；另产出 `documents/question-knowledge-draft.json`（考点→知识点关联草案）。
详细的逐类文件处理口径见 `documents/knowledge-map-ingest-notes.md`。

### 7.1 处理口径摘要

1. **考法归类系列（专题01–20，解析版）**：每专题按「知识N（5年x考）→考点NN」两级体系组织，是本次节点细化的主要依据。182 个考点逐条映射到节点：能并入既有 80 节点的并入（在节点 `meta.kaofaEvidence` 记录考点出处与考情计数），切分更细或覆盖新内容的新建 **66 个节点**（加上交叉校验补建的 `abstract-function`、`random-sampling` 共 68 个新节点）。考情计数 = 该考点「五年考情」栏列出的「年份·试卷」条目数（如 `2025·北京`），**是考频代理值而非题量**，已在 meta 注明。
2. **10年汇编系列（专题01–34）**：覆盖确认与题量证据。34 个专题共 154 个大考点、按题号机械计数约 1600+ 题，作为模块级证据写入 JSON 顶层 `ingestEvidence.shinian`，未逐题入库。
3. **学考真题汇编（专题01–09）**：合格考视角的考点分类（每专题 3–9 个大考点），写入 `ingestEvidence.xuekao`；其中专题01考点四「全称量词与存在量词」的 13 题直接用于 `quantifier` 节点的 frequency。
4. **回归课本（15 个主题，【讲】/【练】）**：【讲】按「课本典例N（☆星级）+ 必备方法 + 真题再现 + 公式定理N」组织，共 61 个典例、49 条公式定理，存入 `ingestEvidence.huigui`——**星级是现成的重要性标注**，后续可用于节点权重/地图尺寸；暂未拆成节点（典例粒度与考法归类体系重叠，待胡老师确认以哪套为准）。
5. **专项练习 3 个文件**：`考2个及以下`/`考3至4个知识点` 两个文件每题块带 `【知识点】专题NN·考点NN` 标注（与10年汇编同编号体系），共 179 个题块标注写入 `ingestEvidence.zhuanxiang`——这是 **question_knowledge 多对多关系的直接数据源**（一题考 2–4 个知识点正是按此分文件组织的）。
6. **公式定理概念手册（10 大模块 41 知识点）**：用作覆盖性交叉校验——41 点中 40 点有对应节点，唯一缺口「抽象函数及其性质」已补建；另补建「随机抽样」。41 点清单存 `ingestEvidence.formulaHandbook`。
7. **知识点填空 5 套 / 公式填空 pptx（16 模块 230 条）/ 2026全国2卷逐题精练**：章节结构与逐题核心考点（19 条）存入 `ingestEvidence`，内容本身（公式条文、填空题）未入库——它们是节点**内容素材**而非结构证据。
8. `人教A版高中数学知识点与公式大全.doc`（老 .doc 格式）：本机 textutil 转换被沙箱拦截，**未处理**（待确认；内容与公式手册/填空系列重叠度高，预计结构增量小）。

### 7.2 新增节点清单（68 个，按模块分组，考情计数降序）

### 集合、逻辑用语与复数（新增 10 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `set-intersection` | 交集运算 | 14 | 交集概念及运算，五年高考稳定第一题 |
| `quantifier` | 全称量词与存在量词 | 13 | 含量词命题的否定与真假判断 |
| `complex-modulus` | 复数的模 | 8 | 模的计算与模的最值 |
| `complex-conjugate` | 共轭复数 | 7 | 共轭复数概念与性质 |
| `complex-concept` | 复数的概念 | 5 | 实部虚部、复数相等、纯虚数 |
| `set-concept-notation` | 集合的含义与表示 | 5 | 元素与集合关系、互异性、列举/描述法表示 |
| `set-union` | 并集运算 | 4 | 并集概念及运算 |
| `complex-geometry` | 复数的几何意义 | 3 | 复平面、点的象限与向量对应 |
| `proposition-truth` | 命题真假判断 | 3 | 命题及其真假的判断 |
| `set-relation-subset` | 集合间的基本关系 | 2 | 子集、真子集、包含关系与由包含关系求参数 |

### 平面向量（新增 3 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `vector-extremum` | 平面向量的最值问题 | 5 | 数量积与模的最值 |
| `vector-angle` | 平面向量的夹角问题 | 2 | 夹角公式与夹角范围 |
| `vector-coordinate-ops` | 平面向量的坐标运算 | 1 | 坐标表示下的加减数乘 |

### 三角函数与解三角形（新增 10 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `trig-graph-transform` | 三角函数的图象变换 | 8 | 平移伸缩变换 |
| `trig-property-synthesis` | 三角函数性质综合 | 6 | 周期单调奇偶对称综合应用 |
| `trig-zero` | 三角函数的零点问题 | 5 | 三角函数零点与ω范围问题 |
| `trig-induction-formula` | 诱导公式 | 4 | 奇变偶不变符号看象限 |
| `triangle-applied` | 解三角形的实际应用 | 3 | 测量、航海等应用题 |
| `triangle-perimeter` | 三角形周长问题 | 2 | 周长计算与范围 |
| `trig-monotonicity` | 三角函数的单调性 | 2 | 正弦余弦型函数单调区间 |
| `trig-parity` | 三角函数的奇偶性 | 2 | 三角函数奇偶性判断 |
| `trig-symmetry` | 三角函数的对称性 | 2 | 对称轴与对称中心 |
| `trig-graph-to-expression` | 由图象确定三角函数解析式 | 1 | 识图求A、ω、φ |

### 数列（新增 10 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `seq-synthesis` | 数列与其他知识的综合 | 8 | 数列与函数、不等式、概率综合 |
| `seq-summation-shift` | 错位相减法求和 | 5 | 错位相减求和 |
| `seq-proof` | 等差等比数列的证明 | 4 | 定义法证明数列类型 |
| `seq-recurrence` | 由递推公式求数列通项 | 4 | 累加累乘、构造法求通项 |
| `seq-summation-group` | 分组求和法 | 3 | 分组转化求和 |
| `arith-seq-properties` | 等差数列性质的应用 | 2 | 下标和性质等 |
| `geom-seq-properties` | 等比数列性质的应用 | 1 | 等比中项与下标积性质 |
| `seq-limit` | 数列的极限 | 1 | 数列极限直观与计算（低频） |
| `seq-summation-abs` | 含绝对值的数列求和 | 1 | 分段去绝对值求和 |
| `seq-summation-split` | 裂项相消法求和 | 1 | 裂项相消求和 |

### 直线与圆（新增 4 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `circle-symmetry-extremum` | 圆的对称与最值问题 | 4 | 圆中的对称与距离最值 |
| `circle-tangent` | 圆的切线问题 | 2 | 切线方程与切线长 |
| `line-angle-distance` | 直线夹角与两点距离 | 2 | 两直线夹角与两点间距离公式 |
| `line-circle-position` | 直线与圆的位置关系 | 2 | 相交相切相离判断 |

### 不等式（新增 3 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `linear-programming` | 线性规划 | 7 | 线性规划（拓展内容，新高考已不作要求） |
| `ineq-fractional` | 分式不等式 | 3 | 分式不等式解法 |
| `ineq-properties` | 不等式的性质 | 3 | 不等式基本性质与比较大小 |

### 函数（新增 7 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `func-symmetry` | 函数的对称性 | 5 | 轴对称与中心对称 |
| `exp-log-computation` | 指数与对数运算 | 4 | 指对数运算法则与化简求值 |
| `func-evaluation` | 函数求值 | 4 | 求函数值，含分段函数求值 |
| `log-application` | 对数的实际应用 | 4 | 对数模型解决实际问题 |
| `func-periodicity` | 函数的周期性 | 2 | 周期函数定义与周期求法 |
| `func-analytic-expr` | 函数解析式求法 | 1 | 待定系数、换元、配凑求解析式 |
| `abstract-function` | 抽象函数及其性质 | 0 | 无解析式的抽象函数：用性质方程研究单调性奇偶性周期性 |

### 导数及其应用（新增 2 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `deriv-zero-application` | 利用导数研究函数零点与方程根 | 9 | 导数法讨论零点个数与方程根 |
| `deriv-seq-prob-synthesis` | 导数与数列、概率的综合 | 3 | 导数跨板块综合题 |

### 圆锥曲线（新增 8 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `conic-slope-area` | 圆锥曲线的斜率与面积问题 | 10 | 斜率与面积综合 |
| `conic-proof` | 圆锥曲线的证明问题 | 5 | 几何性质证明 |
| `hyperbola-asymptote` | 双曲线的渐近线 | 4 | 渐近线方程与应用 |
| `conic-fixed-value` | 圆锥曲线定点定值定直线问题 | 3 | 定点定值证明 |
| `ellipse-focus-triangle` | 椭圆的焦点三角形 | 3 | 焦点三角形面积与性质 |
| `parabola-focal-chord` | 抛物线的焦点弦 | 3 | 焦点弦几何性质 |
| `hyperbola-properties` | 双曲线的基本量计算 | 2 | a、b、c 与实虚轴 |
| `novel-curve` | 新型曲线与新定义 | 2 | 新型曲线与圆锥曲线新定义 |

### 计数原理（新增 2 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `binomial-coefficient-sum` | 二项式系数与项的系数 | 6 | 系数和与系数最值 |
| `permutation-restricted` | 有限制条件的排列问题 | 4 | 特殊元素/位置优先法 |

### 统计与概率（新增 5 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `stat-chart` | 统计图表及其应用 | 5 | 频率分布直方图、茎叶图等 |
| `total-probability` | 全概率公式 | 4 | 全概率与贝叶斯公式 |
| `normal-distribution` | 正态分布 | 3 | 正态分布区间概率 |
| `prob-synthesis` | 概率与其他知识的综合 | 2 | 概率跨板块综合 |
| `random-sampling` | 随机抽样 | 0 | 简单随机抽样与分层随机抽样 |

### 立体几何与空间向量（新增 4 个）

| key | 中文名 | 考情计数 | 说明 |
|---|---|---|---|
| `solid-volume` | 空间几何体的体积 | 18 | 柱锥台球的体积计算 |
| `sphere-section` | 球的截面与切接问题 | 6 | 球与几何体的切接、截面圆 |
| `point-line-plane-relation` | 点线面位置关系的判断 | 5 | 位置关系命题判断 |
| `solid-surface-area` | 空间几何体的表面积 | 4 | 柱锥台球的表面积 |

### 7.3 新增边说明

179 条新边分三类，全部带 provenance：
- **考法归类同组共现边（related, w=0.6）**：同一专题同一「知识N」组内考点对应节点两两连边，机械提取，是弱相关证据（同组共学）。
- **策展前置/相关边（42 条）**：结合教材体系与考法归类编排手工策展，如 `trig-graph-transform→trig-graph-to-expression 0.85`、`conditional-probability→total-probability 0.85`、`hyperbola-properties→hyperbola-asymptote 0.8`。
- **41 点校验补建边（5 条）**：`abstract-function` 与 `random-sampling` 的接入边。
原 80 条首批边全部保留；16 对双向重复边已按高权重去重。

### 7.4 本批新增的待确认问题

9. **节点粒度冲突**：考法归类体系把「交集/并集/补集/交并补混合」拆成 4 个考点，而首批草案只有 `set-operations` + `set-universe-complement` 两点。当前方案是并存（细考点建节点、粗节点保留），造成局部粒度不齐。是否需要统一——把首批粗节点降级为「模块内分组标签」或反之合并细节点？
10. **考情计数口径**：考法归类的「年份·试卷」计数与首批文档的「题次」计数口径不同（一个考点下可能一试卷多题）。两套数字都写在 meta（frequency.count vs kaofaEvidence.examMentions），未做归一化。是否需要统一折算？
11. **回归课本 ☆ 星级**：典例的 ☆☆~☆☆☆☆☆ 是教师现成的重要性标注，是否用于节点地图视觉权重（城市大小）？典例粒度与知识节点的映射关系需胡老师确认。
12. **专项练习的「按知识点个数分卷」**：`考2个及以下`/`考3至4个` 两个文件天然是 question_knowledge 权重≠1 的证据（一题多点）。是否按「1/知识点数」分摊题目-知识点权重，还是统一 w=1？
13. **线性规划节点**：考法归类专题03考点09 标注「拓展，已不做要求」——保留为节点（带说明）还是删除？
