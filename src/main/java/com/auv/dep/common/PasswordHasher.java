package com.auv.dep.common;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

/**
 * 密码哈希（Issue #47）：PBKDF2WithHmacSHA256，JDK 自带实现，不引新依赖。
 *
 * 选型说明：BCrypt 需要新增依赖（jBCrypt/spring-security-crypto），本项目依赖离线预置、
 * 从严控制；PBKDF2 是 JDK {@link SecretKeyFactory} 原生支持的慢哈希，NIST 推荐，
 * 与 BCrypt 同属「加盐 + 可调代价」方案，满足本项目口径。存储格式：
 * {@code pbkdf2$<迭代次数>$<Base64 盐>$<Base64 哈希>}，当前参数下长 83 字符，
 * 在 sys_user.password 的 VARCHAR(100) 内。迭代次数 100_000（OWASP 对
 * PBKDF2-HMAC-SHA256 的建议量级），单次校验约百毫秒级，登录场景可接受。
 */
public final class PasswordHasher {

    public static final String PREFIX = "pbkdf2$";
    private static final int ITERATIONS = 100_000;
    private static final int SALT_BYTES = 16;
    private static final int KEY_BITS = 256;

    private static final SecureRandom RANDOM = new SecureRandom();

    private PasswordHasher() {}

    /** 生成带随机盐的哈希串 */
    public static String hash(String rawPassword) {
        byte[] salt = new byte[SALT_BYTES];
        RANDOM.nextBytes(salt);
        byte[] dk = derive(rawPassword, salt, ITERATIONS);
        Base64.Encoder enc = Base64.getEncoder();
        return PREFIX + ITERATIONS + "$" + enc.encodeToString(salt) + "$" + enc.encodeToString(dk);
    }

    /** 指定盐与迭代次数的确定性哈希（种子数据预计算用，运行时不走此入口） */
    public static String hashWithSalt(String rawPassword, byte[] salt, int iterations) {
        byte[] dk = derive(rawPassword, salt, iterations);
        Base64.Encoder enc = Base64.getEncoder();
        return PREFIX + iterations + "$" + enc.encodeToString(salt) + "$" + enc.encodeToString(dk);
    }

    /** 是否已是本方案的哈希串（存量明文识别：不以此前缀开头即明文） */
    public static boolean isHashed(String stored) {
        return stored != null && stored.startsWith(PREFIX);
    }

    /** 常量时间比对校验；stored 不是哈希格式时返回 false（明文比对由调用方在迁移路径显式处理） */
    public static boolean verify(String rawPassword, String stored) {
        if (rawPassword == null || !isHashed(stored)) {
            return false;
        }
        try {
            String[] parts = stored.split("\\$");
            if (parts.length != 4) {
                return false;
            }
            int iterations = Integer.parseInt(parts[1]);
            byte[] salt = Base64.getDecoder().decode(parts[2]);
            byte[] expected = Base64.getDecoder().decode(parts[3]);
            byte[] actual = derive(rawPassword, salt, iterations);
            return MessageDigest.isEqual(expected, actual);
        } catch (RuntimeException e) {
            return false;
        }
    }

    private static byte[] derive(String rawPassword, byte[] salt, int iterations) {
        try {
            PBEKeySpec spec = new PBEKeySpec(rawPassword.toCharArray(), salt, iterations, KEY_BITS);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (Exception e) {
            throw new IllegalStateException("PBKDF2 派生失败", e);
        }
    }
}
