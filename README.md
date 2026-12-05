# 冬季滑雪团课履约台

教务可以安排滑雪团课、查看实际可用名额并为学员留位。教练按冻结的大纲记录当班实际授课，财务核对现金或课包扣除。模型中的人员、场地、价格和业务规则属于合成案例，服务仅管理课程承诺及现场记录。

## 运行

需要 Node.js 22.16 或更新版本。依赖安装完成后执行：

```sh
npm run build
npm test
npm run demo
npm start
```

演示通过本机 HTTP 从开班一直办理到部分授课结课和归还课时。服务监听 `127.0.0.1`，默认端口 3000。环境变量 `PORT` 和 `DESK_FILE` 指定端口和 SQLite 文件。此工作台的岗位来自可信本机业务客户端，操作请求带 `X-Desk-Actor` 与 `X-Desk-Role`（`office`、`coach`、`finance`）。写入请求需使用 `Content-Type: application/json` 与 `Idempotency-Key`。同一员工、岗位和请求编号重发原请求时可以取回原回执。不同请求内容须使用新编号。

业务时间统一传 Unix 分钟整数；年龄用北京时间开课日期判定。课程、课包、账段和时段采用开始包含、结束不含的区间，要求覆盖整段时，结束点可以相等。金额使用整数分，课包用整数最小课时单位。权重使用 0–10000，现金或课时收费最终按一次四舍五入。正常教学记录仅允许末项是部分履约，结课时保存真实授课依据及费用。预约暂留到期、取消和全班关闭会适时释放预留；已生成费用及旧收付凭据可以继续回查。

## 教务

- 用 `POST /venues`、`POST /coaches` 与 `POST /products` 登记场地、教练和课型。教练有 `endorsements`、最高可教等级 `highest` 与 `availability`。课型用 `stageLabels`、`stageWeights`、`seatMaximum`、`perCoach`、`cashPrice`、`packUnits`、`lateMinutes`、`lateBps`、`noShowBps`、`holdMinutes` 定义人数和履约规则。板种为 `ski` 或 `board`。等级是 `first`、`foundation`、`turns`、`independent`。
- `GET /lessons/planning` 根据场地、课型、起止时间、课长和人数试算一名教练能承担的窗口。 `POST /lessons` 按 `venue`、`product`、`start`、`end`、`coaches` 和 `seatCount` 开班。可选 `productVersion` 使用已发布的指定版本。 `GET /lessons/:id/roster` 查名册、余量和版本。
- `POST /learners` 登记姓名与 `birth`（YYYY-MM-DD）。 `POST /learners/:id/consents` 登记监护人编号、从何时生效及到何时结束，`revoke-consent` 撤回指定授权。教练可在 `POST /learners/:id/assessments` 提交本人有资质的评定。
- `GET /lessons/options` 可按学员、时段和可选课包查询可报名课程及阻塞。现场用 `POST /bookings` 暂留一席，可填 `pack`。确认操作 `POST /bookings/:id/confirm` 需要当前预留版本 `expected`。该字段在换排班、退出、缩班、开课及出勤更正中也用来防止覆盖已有操作。
- `POST /lessons/:id/capacity` 调整名额时可提交明确要释放的暂留编号；正在授课的班不能直接取消。 `GET /learners/:id/itinerary` 查本人的预约、交付结果与课时余额。

## 教学点停课与受保护学位

- 教务用 `POST /venues/:id/suspensions` 送达停课通知（`id`、业务通知编号 `notice`、`from`、`to`、`reason`）。同一通知编号重新送达只取回原回执；编号相同而内容不同会被拒绝。`POST /suspensions/:id/revoke` 只能撤销尚未生效的通知，已生效的保留为历史记录。通知生效期间该教学点不能排入新课，`GET /venues/:id/suspensions` 可查全部通知及状态。
- 到停课边界用 `POST /lessons/:id/suspension`（带 `suspension` 与当前名册版本 `expected`）办理停课。开课后的课不能走此入口，须由现场登记实际授课。只有此时仍已确认、未履约且课次与停课时段重叠的学位获得保护；仅暂留的学位只释放名额，学员在停课前自愿退出的预约按原约定扣费。
- 受保护课时成为独立凭据 `Protection`：记原学员、板种、原课包、原预约与教学点，保护期从原课次开始，保护截止为原课包到期日加上该教学点与本课重叠的全部有效停课通知的**并集分钟数**，多次重叠停课不会重复延长同一份权益。保护课时不回流普通课包余额：`GET /packs/:id` 单列 `protectedReserve`，其他教务窗口的普通余额查询保持原口径。
- 接续新课时，`POST /bookings` 可传 `funding`（`kind` 为 `pack` 或 `protection` 的凭据列表，合计须正好覆盖课型 `packUnits`），也可继续用单个 `pack`。`GET /lessons/:id/coverage?learner=...` 列出能覆盖该课的全部普通课包与保护凭据、各自可用量和阻塞原因；跨恢复边界或涉及另一个教学点时据此核对。保护凭据只在补办窗口内有效，窗口不覆盖整段课程时拒绝。`GET /learners/:id/protections` 查本人的保护凭据余额，`GET /lessons/options` 支持重复的 `source=kind:id:units` 参数试算组合出资。
- 学员接受接续确认后，运营方撤销尚未生效的停课决定不影响已经确认的接续。教务可照常改约或取消带保护的预约；账单按出资凭据拆分 `sources`，原因区分 `teaching`（继续履约）、`protected_stop`（运营方停课释放为保护凭据，零扣用）、`operator`（普通停班）、`withdrawal`（学员主动退出，按冻结比例扣用并落到各凭据）与 `absent`。历史订单始终按变更当时冻结的报价与账单凭据复读，对账 `GET /finance/reconcile` 分别核对普通课包与保护凭据的扣用上限。

## 教学与收款

- 到开课时间后由该班授权教练调用 `POST /field/lessons/:id/open` 冻结已确认名册。 `POST /field/bookings/:id/checkin` 确认现场资格。 `stages` 接受阶段（从 0 开始）、完成量、时间和备注。 `correct-stage` 可更正本人登记的末项阶段。 `resolve` 按实际情况写入 `taught`、`interrupted`、`excused`、`absent`。
- 班次结束后调用 `POST /field/lessons/:id/close`。所有已确认学员必须有出勤结论；结账失败会撤销该次操作中的所有账单。 `GET /lessons/:id/brief` 可看到尚缺哪一项资料。
- 财务用 `POST /packs` 登记个人课包。用 `POST /payments` 按账单收款，`POST /credits` 根据原付款登记退款。已封存账段不能补写旧业务时间。预览及关账由 `GET /periods/preview` 与 `POST /periods` 提供。关账输入包括起止时间和当前预览的应收、实收、退款、课时与跨段实收。
- `GET /invoices/:id/explain` 展开冻结价格、计算依据、阶段结果和实收记录。 `GET /finance/reconcile` 核查凭据、课包和闭班有无不一致。 `GET /periods/:id` 查当时归入账段的票据。 `GET /audit` 可按 `subject`、`after`、`limit` 查操作索引。

源码按课型资格与排班、学位和课包、现场授课、财务凭据与本地接入组织。SQLite 事务在同一提交中保存业务状态和原请求回执。测试包括并发预约、授权撤回、部分履约、迟到退款，以及服务重开后按原请求取回回执。
