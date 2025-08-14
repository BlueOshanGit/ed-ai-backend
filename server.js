const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const dotenv = require('dotenv');
const path = require('path');
const cors = require('cors');
const morgan = require('morgan');
const cron = require('node-cron');
const runPoller = require('./src/lib/poller');
const checkDNSBL = require('./src/lib/blockListCheck');

dotenv.config();

const app = express();

// Middleware
app.use(express.json());
app.use(cookieParser());
app.use(cors());
app.use(morgan('dev'));
app.use(express.static(path.join(__dirname, 'public')));

// View Engine
app.set('view engine', 'hbs');
app.set('views', path.join(__dirname, 'views'));

// Session
app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
}));

app.use(cors({ origin: 'http://localhost:5000', credentials: true }));


// Routes
// app.use('/', require('./src/routes/index'));
app.use('/auth', require('./src/routes/auth'));
app.use('/users', require('./src/routes/users'));
app.use('/reports', require('./src/routes/reports'));
app.use('/postmaster', require('./src/routes/postmaster'));
app.use('/snds', require('./src/routes/snds'));

app.get('/', (req, res) => {
    res.render('index', { title: 'Test SaaS UI', message: 'Welcome to the backend test panel' });
  });

//Every 10 minutes
// cron.schedule('*/1 * * * *', async () => {
//   await runPoller();
// });

app.listen(3000, () => console.log('Server running at http://localhost:3000'));
