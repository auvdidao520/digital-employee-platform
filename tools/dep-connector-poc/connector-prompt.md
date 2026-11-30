# dep 来源事件的路由规则（给 Router 的 connector 专属 prompt）

来源 `dep` 的事件是数字员工平台的业务工单，不是闲聊：

- `kind=platform_task.submitted`：一律用 task_create 建单，标题用
  事件 content.title，worker 需要的任务全文在事件 content.text 里，
  建单时把平台任务标识（subject id）作为路由事实一并给出。
- `kind=platform_task.followup`：这是对已有工单追问的人工答复，
  subject 与原工单相同；优先用 task_route 把它作为 owner 输入送回
  原工单续跑，不要新建工单。
- 结果、提问与进展都通过该事件的 reply_route（message.reply）回传，
  正文用 worker 草稿原文，不要改写。
