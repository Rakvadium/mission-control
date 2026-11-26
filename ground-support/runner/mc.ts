import { main } from "./cli.ts";
import { homeContext } from "./home.ts";

process.exitCode = await main(process.argv.slice(2), homeContext());
