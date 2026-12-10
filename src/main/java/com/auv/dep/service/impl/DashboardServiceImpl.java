package com.auv.dep.service.impl;

import com.auv.dep.entity.Task;
import com.auv.dep.mapper.DigitalEmployeeMapper;
import com.auv.dep.mapper.TaskMapper;
import com.auv.dep.service.DashboardService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Service
public class DashboardServiceImpl implements DashboardService {

    /** 状态固定展示顺序（与契约状态机一致） */
    private static final String[] STATUS_ORDER = {"待派发", "待接单", "执行中", "待审核", "已完成"};

    @Autowired
    private DigitalEmployeeMapper employeeMapper;

    @Autowired
    private TaskMapper taskMapper;

    @Override
    public Map<String, Object> summary(Integer spaceId) {
        Map<String, Object> data = new LinkedHashMap<>();
        int employeeCount = employeeMapper.countInSpace(spaceId);
        int taskCount = taskMapper.countInSpace(spaceId);
        int finished = taskMapper.countByStatusInSpace(spaceId, "已完成");
        double finishRate = taskCount == 0 ? 0 : Math.round(finished * 1000.0 / taskCount) / 10.0;
        Double avgScore = employeeMapper.avgOfAvgScoreInSpace(spaceId);

        data.put("employeeCount", employeeCount);
        data.put("taskCount", taskCount);
        data.put("finishRate", finishRate);
        // 无任何已评估员工时保持 null，前端显示「暂无」，不当成全员 0 分（Issue #287）
        data.put("avgScore", avgScore);

        // 状态分布：契约五状态按固定顺序输出、缺失补 0；原生工单等其余状态（如待核对）
        // 随后逐项列出，保证分布合计等于任务总量，不漏算也不误归已完成（Issue #288）
        Map<String, Integer> grouped = new LinkedHashMap<>();
        for (Map<String, Object> row : taskMapper.countGroupByStatusInSpace(spaceId)) {
            grouped.put(String.valueOf(row.get("status")), Integer.valueOf(String.valueOf(row.get("cnt"))));
        }
        List<Map<String, Object>> statusDist = new ArrayList<>();
        for (String status : STATUS_ORDER) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("status", status);
            Integer count = grouped.remove(status);
            item.put("count", count == null ? 0 : count);
            statusDist.add(item);
        }
        grouped.entrySet().stream()
                .sorted(Map.Entry.<String, Integer>comparingByValue().reversed()
                        .thenComparing(Map.Entry::getKey))
                .forEach(entry -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("status", entry.getKey());
                    item.put("count", entry.getValue());
                    statusDist.add(item);
                });
        data.put("statusDist", statusDist);

        List<Map<String, Object>> recent = new ArrayList<>();
        for (Task t : taskMapper.findRecentInSpace(spaceId, 5)) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", t.getId());
            item.put("title", t.getTitle());
            item.put("employeeName", t.getAssigneeName());
            item.put("status", t.getStatus());
            item.put("score", t.getScore());
            recent.add(item);
        }
        data.put("recentTasks", recent);
        return data;
    }
}
