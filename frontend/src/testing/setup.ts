import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// vitest の globals を使わないので、Testing Library の自動の後片付けが効かない。テストごとに描いたものを外す
afterEach(cleanup);
