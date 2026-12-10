package com.auv.dep.common;

/** Explicit task domain error; its message is safe for business API responses. */
public final class TaskInputException extends IllegalArgumentException {
    public TaskInputException(String message) { super(message); }
}
