// These are local Jenkins agent identities. Only the two wrappers take no arguments.
export const JENKINS_AGENTS = [
  { name: "MacBook", script: "connect-macbook.sh" },
  { name: "Mac Studio", script: "connect-macstudio.sh" },
] as const;
