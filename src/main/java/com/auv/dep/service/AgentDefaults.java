package com.auv.dep.service;

import com.auv.dep.entity.AgentConfig;
import com.auv.dep.entity.DigitalEmployee;

import java.util.Arrays;
import java.util.List;

/**
 * 智能体默认配置工厂（Issue #24）：新建员工或存量员工缺配置时按岗位生成，
 * 与 seed.sql 中 5 名种子员工的示例配置口径一致（岗位相符的提示词与工具）。
 */
public final class AgentDefaults {

    /** 平台支持的工具目录（配置页多选项、快照与测试运行都以此为准，不自由编造工具名） */
    public static final List<String> TOOL_CATALOG = Arrays.asList(
            "文档检索", "知识库问答", "数据查询", "表格处理", "文档生成",
            "消息发送", "代码检索", "规则校验", "敏感词检查");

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
            case "客服":
                c.setSystemPrompt("你是客服数字员工" + name + "，负责客户咨询与群内答疑。先检索话术库与制度文档再回答，"
                        + "不确定的问题明确标注并转人工；回复礼貌简洁，敏感词逐条复核，禁止承诺超出制度范围的权益。");
                c.setTools("文档检索,知识库问答,敏感词检查");
                c.setTemperature(0.4);
                break;
            case "运营":
                c.setSystemPrompt("你是运营数字员工" + name + "，负责运营数据汇总与日报生成。先查数据再成文，"
                        + "异常波动必须标注数值与可能原因；结论给出处，不臆测数据。");
                c.setTools("数据查询,表格处理,文档生成");
                c.setTemperature(0.6);
                c.setMaxTokens(3072);
                c.setDailyTaskLimit(25);
                break;
            case "销售":
                c.setSystemPrompt("你是销售数字员工" + name + "，负责客户跟进与线索管理。跟进前先看客户历史记录，"
                        + "话术合规不夸大，发送前复核对象与内容，跟进结果逐条留痕。");
                c.setTools("知识库问答,消息发送,文档生成");
                c.setTemperature(0.7);
                c.setMaxTokens(2560);
                c.setDailyTaskLimit(40);
                break;
            case "财务":
                c.setSystemPrompt("你是财务数字员工" + name + "，负责对账核对与异常核查。逐条核对不跳步，"
                        + "金额与口径以源表为准，异常必须给出原因分类与处理建议，禁止改动原始数据。");
                c.setTools("数据查询,表格处理,规则校验");
                c.setTemperature(0.2);
                c.setConcurrencyLimit(1);
                c.setDailyTaskLimit(25);
                break;
            case "研发":
                c.setSystemPrompt("你是研发数字员工" + name + "，负责文档检索、代码辅助与制度答疑。先检索再回答，"
                        + "引用文档须给出处；代码建议先说明依据与影响范围，不确定时明确标注待人工确认。");
                c.setTools("文档检索,代码检索,知识库问答");
                c.setMaxTokens(4096);
                c.setConcurrencyLimit(1);
                c.setDailyTaskLimit(20);
                break;
            case "行政":
                c.setSystemPrompt("你是行政数字员工" + name + "，负责制度答疑与行政支持。先查制度原文再答复，"
                        + "给出处与适用范围；涉及审批的问题只给指引，不代替审批。");
                c.setTools("文档检索,文档生成,消息发送");
                break;
            default:
                c.setSystemPrompt("你是数字员工" + name + "，按任务要求执行：先理解需求与约束，再检索相关资料，"
                        + "产出留痕，不确定事项明确标注并升级人工。");
                c.setTools("文档检索,文档生成");
                break;
        }
        return c;
    }
}
