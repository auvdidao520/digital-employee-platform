package com.auv.dep;

import com.auv.dep.service.vika.VikaProperties;
import org.springframework.beans.factory.support.BeanDefinitionRegistry;
import org.springframework.context.support.ClassPathXmlApplicationContext;
import org.springframework.core.env.MapPropertySource;
import org.springframework.scheduling.config.TaskManagementConfigUtils;

import java.io.File;
import java.util.Collections;

/** Real Spring/MyBatis initialization against a test-owned SQLite file. */
final class SmokeTestContext {

    private SmokeTestContext() {}

    static ClassPathXmlApplicationContext open(File directory) {
        return open(directory, Collections.<String,Object>emptyMap());
    }

    static ClassPathXmlApplicationContext open(File directory, java.util.Map<String,Object> overrides) {
        String url = "jdbc:sqlite:" + new File(directory, "smoke.db").getAbsolutePath();
        ClassPathXmlApplicationContext ctx = new ClassPathXmlApplicationContext();
        ctx.setConfigLocation("spring.xml");
        java.util.Map<String,Object> properties = new java.util.HashMap<>(overrides);
        properties.put("vika.enabled", "false");
        ctx.getEnvironment().getPropertySources().addFirst(new MapPropertySource("smokeTestOverrides", properties));
        ctx.addBeanFactoryPostProcessor(factory -> {
            // Set literal URLs before any singleton can initialize, independent of placeholder precedence.
            factory.getBeanDefinition("dataDirCreator").getPropertyValues().add("jdbcUrl", url);
            factory.getBeanDefinition("dataSource").getPropertyValues().add("url", url);
            factory.getBeanDefinition("databaseInitializer").getPropertyValues().add("jdbcUrl", url);
            // Tests invoke scheduled services explicitly; never let background ticks race fixtures.
            BeanDefinitionRegistry registry = (BeanDefinitionRegistry) factory;
            String scheduler = TaskManagementConfigUtils.SCHEDULED_ANNOTATION_PROCESSOR_BEAN_NAME;
            if (registry.containsBeanDefinition(scheduler)) {
                registry.removeBeanDefinition(scheduler);
            }
        });
        try {
            ctx.refresh();
            if (ctx.getBean(VikaProperties.class).isEnabled()) {
                throw new IllegalStateException("Smoke tests must start with Vika disabled");
            }
            return ctx;
        } catch (RuntimeException | Error e) {
            ctx.close();
            throw e;
        }
    }
}
