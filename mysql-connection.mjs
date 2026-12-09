import fs from 'node:fs';
import mysql from 'mysql2/promise';

export function mysqlConfig(database = process.env.CHATTERBOX_MYSQL_DATABASE) {
  const host = process.env.CHATTERBOX_MYSQL_HOST || '127.0.0.1';
  const ca = process.env.CHATTERBOX_MYSQL_CA;
  const publicKey = process.env.CHATTERBOX_MYSQL_SERVER_PUBLIC_KEY;
  if (!ca && !['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('Configure CHATTERBOX_MYSQL_CA for a MySQL connection outside loopback.');
  }
  const port = Number(process.env.CHATTERBOX_MYSQL_PORT || 3306);
  if (!database || !process.env.CHATTERBOX_MYSQL_USER) {
    throw new Error('Set CHATTERBOX_MYSQL_DATABASE and CHATTERBOX_MYSQL_USER before connecting.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid CHATTERBOX_MYSQL_PORT');
  return {
    host,
    port,
    user: process.env.CHATTERBOX_MYSQL_USER,
    password: process.env.CHATTERBOX_MYSQL_PASSWORD,
    database,
    charset: 'utf8mb4',
    timezone: 'Z',
    dateStrings: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectTimeout: 5000,
    ...(ca && { ssl: { ca: fs.readFileSync(ca), rejectUnauthorized: true, verifyIdentity: true } }),
    ...(publicKey && { serverPublicKey: fs.readFileSync(publicKey) }),
  };
}

export const connectMysql = (database) => mysql.createConnection(mysqlConfig(database));
export const createMysqlPool = () => mysql.createPool({ ...mysqlConfig(), connectionLimit: 6 });
export const sqlDate = (value) => value ? new Date(value) : null;
export const epoch = (value) => value ? value.getTime() : 0;

export async function acquireWriter(connection) {
  const [[row]] = await connection.query("SELECT GET_LOCK(CONCAT('chatterbox:', MD5(DATABASE())), 0) AS acquired");
  if (Number(row.acquired) !== 1) throw new Error('The selected MySQL database already has a Chatterbox writer.');
}

export async function transaction(connection, run) {
  await connection.beginTransaction();
  try {
    const result = await run();
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}
