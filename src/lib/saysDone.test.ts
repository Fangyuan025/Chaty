import { describe, expect, it } from "vitest";
import { saysDone } from "./saysDone";

describe("a thought that ends with the work done", () => {
  it("is told by its last sentence", () => {
    for (const t of [
      "命令执行成功,返回了 \"hello-probe\" 输出,退出码为 0。任务完成,现在需要给用户一个简洁的总结。",
      "list_dir 返回空目录,说明 notes 文件夹创建成功且是空的。任务完成,现在给用户一个简洁的总结。\n",
      "结果都是 notes/ 存在。任务已经完成,现在可以直接给用户一个总结,不用再调用工具了。",
      "说明 mkdir 命令成功创建了文件夹。任务完成,现在可以用简洁的中文总结给用户。",
      "所有验证都通过了,notes 文件夹已成功创建在工作区根目录下。现在可以用简洁的中文总结给用户。",
      "不过 notes 文件夹确实创建成功了(之前 list_dir 确认过)。现在只剩最后一步,可以直接交付最终答复了。",
      "- 测试: 有两个单元测试,测试 tidesOn 和 fmtTime 功能\n\n现在可以总结给用户了。",
      "三个文件都看完了,信息足够直接回答用户的问题了。",
      "That covers all three files. I have enough information to answer the user.",
      "The folder is there. The task is complete, so I'll give the user a short summary.",
      "All 12 tests passed.\n\nNow I can summarize the change for the user, no need to run anything else.",
    ])
      expect(saysDone(t), t).toBe(true);
  });
  it("is not one with something still to do", () => {
    for (const t of [
      "",
      "bash 命令执行成功(exit 0),现在应该用 list_dir 确认文件夹确实创建成功了,给用户一个确定的反馈。先看一下目录。",
      "写入已经完成。先跑一遍测试,然后给用户总结。",
      "文件已经改完了,给用户总结之前再确认一下端口。",
      "第一步已完成。接下来读取 src/main.ts。",
      "The edit is done. Let me run the tests before I summarize it for the user.",
      "Step one is complete. Now read the config.",
      "The user wants a summary of the README. Let me read it.",
      "用户想要一个 README 的总结。需要读取 README.md。",
      "用户要我总结这个项目,需要给用户一个总结。",
      "用户问这个项目是做什么的,我可以直接回答,但先看一下 README。",
      "现在可以回答一半,还需要看 utils.js 才能给用户完整的说明。",
    ])
      expect(saysDone(t), t).toBe(false);
  });
});
