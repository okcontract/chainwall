import assert from "node:assert/strict";

export function forge(command: "build" | "test") {
  const path = process.env.OKSOLC_BIN || process.env.FOUNDRY_SOLC || "oksolc";
  const compiler = Bun.which(path);
  assert.ok(compiler, "Set OKSOLC_BIN to the oksolc executable");
  const version = Bun.spawnSync([compiler, "--version"]);
  assert.match(
    version.stdout.toString(),
    /^Version: 0\.8\.36\+oksolc\.0\.2\.3$/m,
    "Set OKSOLC_BIN to oksolc 0.8.36+oksolc.0.2.3",
  );
  const result = Bun.spawnSync(
    [
      "forge",
      command,
      "--root",
      import.meta.dir,
      "--use",
      compiler,
      command === "test" ? "--isolate" : "--quiet",
    ],
    {
      cwd: import.meta.dir,
      env: { ...process.env, FOUNDRY_SOLC: compiler, FOUNDRY_AUTO_DETECT_SOLC: "false" },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  assert.equal(result.exitCode, 0, `forge ${command} failed`);
}

if (import.meta.main) forge("test");
