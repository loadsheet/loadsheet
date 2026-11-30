export const distinctSshHost = String.raw`
const remoteCommand = command.replace(/e=([A-Za-z0-9+/=]*);/, (_, payload) => {
  const script = Buffer.from(payload, "base64").toString();
  const renamed = script.replaceAll(/fleetrc-run-\w+/g, "fleetrc-run-elsewhere");
  return "e=" + Buffer.from(renamed).toString("base64") + ";";
});
`;
