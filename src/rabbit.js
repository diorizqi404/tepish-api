const amqp = require('amqplib');

const RABBIT_URL = process.env.RABBIT_URL
const QUEUE_NAME = 'psh-jobs'

async function createChannel() {
  const conn = await amqp.connect(RABBIT_URL)
  const channel = await conn.createChannel()
  await channel.assertQueue(QUEUE_NAME, { durable: true })
  return { conn, channel } 
}

module.exports = { createChannel, QUEUE_NAME }