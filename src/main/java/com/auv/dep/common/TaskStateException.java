package com.auv.dep.common;

/** Explicit task domain error; its message is safe for business API responses. */
public final class TaskStateException extends IllegalStateException {
    public TaskStateException(String message) { super(message); }
}
