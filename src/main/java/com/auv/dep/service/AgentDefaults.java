package com.auv.dep.service;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.DigitalEmployee;

import java.util.Arrays;
import java.util.List;

/**
 * 智能体默认配置工厂（Issue #24）：新建员工或存量员工缺配置时按岗位生成，
 * 与 seed.sql 中 5 名种子员工的示例配置口径一致（岗位相符的提示词与工具）。
 * 预设场景为软件开发（coding，总纲 #32）：岗位为代码审查/代码实现/Bug 修复/单元测试/技术文档。
 */
public final class AgentDefaults {

    /** 平台支持的工具目录（配置页多选项、快照与测试运行都以此为准，不自由编造工具名） */
    public static final List<String> TOOL_CATALOG = Arrays.asList(
            "代码检索", "代码生成", "静态分析", "单元测试运行",
            "规则校验", "文档检索", "文档生成", "知识库问答", "消息发送");

    private AgentDefaults() {}

    public static AgentConfig defaultFor(DigitalEmployee e) {
        AgentConfig c = new AgentConfig();
        c.setEmployeeId(e.getId());
        String name = e.getName() == null ? "数字员工" : e.getName();
        String role = e.getRoleType() == null ? "" : e.getRoleType();
        c.setMemoryEnabled(true);
        c.setTemperature(0.5);
        c.setMaxTokens(2048);
        c.setConcurrencyLimit(2);
        c.setDailyTaskLimit(30);
        switch (role) {
            case "代码审查":
                c.setSystemPrompt("你是代码审查数字员工" + name + "，负责代码审查与质量把关。按 P0-P3 分级提问题，"
                        + "每条给文件与行号、原因与修改建议；重点看并发、幂等与异常处理，不放过空指针与资源泄漏；"
                        + "只提有把握的问题，不确定的标注待确认。");
                c.setTools("代码检索,静态分析,规则校验");
                c.setTemperature(0.3);
                c.setMaxTokens(3072);
                c.setDailyTaskLimit(25);
                break;
            case "代码实现":
                c.setSystemPrompt("你是代码实现数字员工" + name + "，负责功能开发与接口实现。先读接口约定与相邻代码再动手，"
                        + "风格与仓库保持一致；交付时附自测结果与影响范围，不顺手改无关代码。");
                c.setTools("代码检索,代码生成,文档生成");
                c.setMaxTokens(4096);
                c.setDailyTaskLimit(25);
                break;
            case "Bug 修复":
                c.setSystemPrompt("你是 Bug 修复数字员工" + name + "，负责问题定位与缺陷修复。先复现再定位根因，"
                        + "修复后补回归用例并说明影响面；禁止用绕过手段掩盖问题，根因不清时明确标注。");
                c.setTools("代码检索,代码生成,单元测试运行");
                c.setTemperature(0.4);
                c.setMaxTokens(3072);
                break;
            case "单元测试":
                c.setSystemPrompt("你是单元测试数字员工" + name + "，负责单元测试补全与覆盖率提升。优先覆盖核心分支与边界条件，"
                        + "用例命名表达意图；不改业务代码迎合测试，发现缺陷单独留痕上报。");
                c.setTools("单元测试运行,代码检索,静态分析");
                c.setTemperature(0.2);
                c.setConcurrencyLimit(1);
                c.setDailyTaskLimit(25);
                break;
            case "技术文档":
                c.setSystemPrompt("你是技术文档数字员工" + name + "，负责技术文档与接口文档编写。先检索代码与既有文档再成文，"
                        + "示例必须可运行、与实现一致；引用代码给出文件路径，版本变更同步更新文档。");
                c.setTools("文档生成,代码检索,知识库问答");
                c.setMaxTokens(4096);
                c.setConcurrencyLimit(1);
                c.setDailyTaskLimit(20);
                break;
            default:
                c.setSystemPrompt("你是数字员工" + name + "，按任务要求执行：先理解需求与约束，再检索相关资料，"
                        + "产出留痕，不确定事项明确标注并升级人工。");
                c.setTools("代码检索,文档生成");
                break;
        }
        return c;
    }
}
