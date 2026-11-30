package com.auv.dep.vo;

import com.auv.dep.entity.AgentConfig;

import java.util.List;

/**
 * 控制台测试运行结果（Issue #24）：平台内模拟执行，不调用真实模型/Vika、不产生任务。
 * 如实标注 simulated=true 与实际用到的配置，方便演示时讲清口径。
 */
public class AgentTestRunVO {
    /** 恒为 true：本结果是平台内模拟执行 */
    private boolean simulated;
    private String notice;
    private String input;
    /** 本次模拟实际引用的配置快照 */
    private AgentConfig config;
    /** 记忆开启时带入的历史上下文；关闭时为不带入的明确说明 */
    private String historyContext;
    /** 启用的工具清单（模拟中仅列示与做关键词命中提示，不真实调用工具） */
    private List<String> tools;
    /** 模拟产出文本（由配置与输入规则化生成，非模型回复） */
    private String output;

    public boolean isSimulated() { return simulated; }
    public void setSimulated(boolean simulated) { this.simulated = simulated; }
    public String getNotice() { return notice; }
    public void setNotice(String notice) { this.notice = notice; }
    public String getInput() { return input; }
    public void setInput(String input) { this.input = input; }
    public AgentConfig getConfig() { return config; }
    public void setConfig(AgentConfig config) { this.config = config; }
    public String getHistoryContext() { return historyContext; }
    public void setHistoryContext(String historyContext) { this.historyContext = historyContext; }
    public List<String> getTools() { return tools; }
    public void setTools(List<String> tools) { this.tools = tools; }
    public String getOutput() { return output; }
    public void setOutput(String output) { this.output = output; }
}
