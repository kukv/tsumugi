import { expect, test } from "bun:test";
import * as task from "../domain/task/task";
import { type Event, type Publisher, Publishers } from "./events";

const event = (id: string): Event => ({ type: "TaskChanged", task: task.parseID(id) });
const e1 = event("0193f3a0-0000-7000-8000-000000000001");
const e2 = event("0193f3a0-0000-7000-8000-000000000002");

// 受けたイベントを got に「名前:e1」の形で残す発行先
function recorder(name: string, got: string[], then: () => void = () => {}): Publisher {
  return {
    publish: (e) => {
      got.push(`${name}:${e === e1 ? "e1" : "e2"}`);
      then();
    },
  };
}

test("足した発行先に、足した順で届く。外したものには届かない", () => {
  const got: string[] = [];
  const ps = new Publishers();
  const removeA = ps.add(recorder("a", got));
  ps.add(recorder("b", got));
  ps.publish(e1);
  removeA();
  removeA();
  ps.publish(e2);
  expect(got).toEqual(["a:e1", "b:e1", "b:e2"]);
});

test("配っている途中で外れても、残りには 1 回ずつ届く", () => {
  const got: string[] = [];
  const ps = new Publishers();
  const removeA = ps.add(recorder("a", got, () => removeA()));
  ps.add(recorder("b", got));
  ps.publish(e1);
  ps.publish(e2);
  expect(got).toEqual(["a:e1", "b:e1", "b:e2"]);
});
