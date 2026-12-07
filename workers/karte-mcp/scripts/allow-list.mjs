const hostname = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const emailName = /^[a-z0-9!#$%&'*+/=?^`{|}~_-]+(?:\.[a-z0-9!#$%&'*+/=?^`{|}~_-]+)*$/i;
export const validHostname = value => value.length <= 253 && hostname.test(value) &&
  value.split(".").every(label => label.length <= 63);
export const validEmail = value => {
  const parts = value.split("@");
  return value.length <= 254 && parts.length === 2 && parts[0].length <= 64 &&
    emailName.test(parts[0]) && validHostname(parts[1]);
};
