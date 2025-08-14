const jwt = require('jsonwebtoken');
const jwkToPem = require('jwk-to-pem');
const axios = require('axios');

const { USER_POOL_ID, REGION, JWT_SECRET } = require('../config/cognito');

let pems;

const getPems = async () => {
  if (pems) return pems;
  const url = `https://cognito-idp.${REGION}.amazonaws.com/${USER_POOL_ID}/.well-known/jwks.json`;
  const { data } = await axios.get(url);
  pems = {};
  data.keys.forEach(key => {
    pems[key.kid] = jwkToPem(key);
  });
  return pems;
};

module.exports = async (req, res, next) => {
  if (req.session && req.session.user) {
    req.user = req.session.user;
    return next();
  }
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'Missing token' });

  try {
    const decoded = jwt.decode(token, { complete: true });
    const pem = (await getPems())[decoded.header.kid];

    jwt.verify(token, JWT_SECRET, (err, payload) => {
      if (err) {
        if (err.name === 'TokenExpiredError') {
          return res.status(401).json({ message: 'Token expired' });
        }
        return res.status(403).json({ message: 'Invalid token' });
      }

      req.user = {
        email: payload.email,
        tenant_id: payload['custom:tenant_id'],
        role: payload['custom:role'],
        sub: payload.sub,
      };

      next();
    });
  } catch (err) {
    res.status(500).json({ message: 'Token validation error', error: err.message });
  }
};