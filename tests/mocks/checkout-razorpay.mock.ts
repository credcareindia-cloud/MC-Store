// Records payment orders instead of calling Razorpay.
export const razorpayCalls: any[] = []
export default class Razorpay {
  orders: { create: (opts: any) => Promise<any> }
  constructor(_opts: any) {
    this.orders = {
      create: async (opts: any) => {
        razorpayCalls.push(opts)
        return { id: "order_TEST123", amount: opts.amount, currency: opts.currency, receipt: opts.receipt }
      },
    }
  }
}
