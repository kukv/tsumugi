// 同梱のスキル(SKILL.md)を Bun の text の import で読むための型(bun-types は *.md を宣言しない)。
declare module "*.md" {
  const text: string;
  export default text;
}
