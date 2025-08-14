exports.extractDateFromName = (name) => {
    const match = name.match(/trafficStats\/(\d{8})$/);
    if (!match) return null;
    const dateStr = match[1];
    return `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;
  };
  