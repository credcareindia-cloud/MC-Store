import { NextResponse } from "next/server"
import { sql } from "@/lib/database"
import { withTransaction } from "@/lib/db"
import { cookies } from "next/headers"
import { jwtVerify } from "jose"
import nodemailer from 'nodemailer'
import { SITE_CONTACT_EMAIL, SITE_PHONE_DISPLAY, SITE_PHONE_E164 } from '@/lib/site-contact'
import { IS_COD_ENABLED } from '@/lib/payment-config'
import {
  calculateCheckoutTotals,
  findPriceMismatch,
  CheckoutPricingError,
  PRICE_CHANGED_MESSAGE,
  toMinorUnits,
} from "@/lib/pricing/checkout-total"
import { verifyRazorpayPaymentForOrder } from "@/lib/pricing/razorpay-payment-check"

const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET || "your-secret-key-change-in-production")

// Email configuration
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
})

// //Order Alert mail
// ORDER_ALERT_MAIL : process.env.ORDER_ALERT_MAIL

// Function to send order confirmation email
async function sendOrderConfirmationEmail(orderData: any, orderId: number, orderNumber: string) {
  try {
    const customerEmail = orderData.customerEmail
    if (!customerEmail) {
      console.log('No customer email provided, skipping email notification')
      return
    }

    const currency = orderData.currency || 'AED'
    const currencySymbol = currency === 'AED' ? 'AED' : '₹'

    const subtotal = orderData.originalAmount - (currency === 'AED' ? 20 : 70) || 0
    const deliveryFee = orderData.orderType === 'delivery' ?
      (currency === 'AED' ?
        (subtotal >= 200 ? 0 : (subtotal >= 50 ? 10 : 20)) :
        (subtotal >= 3000 ? 0 : 70)
      ) : 0
    const finalTotal = orderData.totalAmount || (subtotal + deliveryFee - (orderData.discountAmount || 0))

    // Create order items HTML
    let itemsHtml = ''
    orderData.items.forEach((item: any, index: number) => {
      const itemPrice = parseFloat(item.unitPrice) || 0
      const itemTotal = itemPrice * item.quantity
      itemsHtml += `
        <tr style="border-bottom: 1px solid #eee;">
          <td style="padding: 10px; text-align: left;">${index + 1}. ${item.menuItemName}${item.variantName && item.variantName !== 'Default' ? ` - ${item.variantName}` : ''}</td>
          <td style="padding: 10px; text-align: center;">${item.quantity}</td>
          <td style="padding: 10px; text-align: right;">${currencySymbol} ${itemPrice.toFixed(2)}</td>
          <td style="padding: 10px; text-align: right; font-weight: bold;">${currencySymbol} ${itemTotal.toFixed(2)}</td>
        </tr>
      `
    })

    const emailHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Order Confirmation</title>
      </head>
      <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background: linear-gradient(135deg, #f97316, #dc2626); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
          <h1 style="color: white; margin: 0; font-size: 28px;">🎉 Order Confirmed!</h1>
          <p style="color: white; margin: 10px 0 0 0; font-size: 16px;">Thank you for your order with Motoclub</p>
        </div>

        <div style="background: #fff; padding: 30px; border: 1px solid #ddd; border-top: none; border-radius: 0 0 10px 10px;">
          <h2 style="color: #f97316; margin-bottom: 20px;">Order Details</h2>

          <div style="background: #f8f9fa; padding: 15px; border-radius: 5px; margin-bottom: 20px;">
            <p style="margin: 5px 0;"><strong>Order Number:</strong> ${orderNumber}</p>
            <p style="margin: 5px 0;"><strong>Customer:</strong> ${orderData.customerName}</p>
            <p style="margin: 5px 0;"><strong>Phone:</strong> ${orderData.customerPhone}</p>
            <p style="margin: 5px 0;"><strong>Order Type:</strong> ${orderData.orderType.charAt(0).toUpperCase() + orderData.orderType.slice(1)}</p>
            <p style="margin: 5px 0;"><strong>Payment:</strong> ${orderData.paymentMethod === 'upi' ? 'UPI Payment' : 'Cash on Delivery'}</p>
            ${orderData.deliveryAddress ? `<p style="margin: 5px 0;"><strong>Delivery Address:</strong> ${orderData.deliveryAddress}</p>` : ''}
          </div>

          <h3 style="color: #f97316; margin-bottom: 15px;">Order Items</h3>
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
            <thead>
              <tr style="background: #f8f9fa;">
                <th style="padding: 10px; text-align: left; border-bottom: 2px solid #ddd;">Item</th>
                <th style="padding: 10px; text-align: center; border-bottom: 2px solid #ddd;">Qty</th>
                <th style="padding: 10px; text-align: right; border-bottom: 2px solid #ddd;">Price</th>
                <th style="padding: 10px; text-align: right; border-bottom: 2px solid #ddd;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>

          <div style="border-top: 2px solid #f97316; padding-top: 15px;">
            <div style="display: flex; justify-content: space-between; margin-bottom: 10px;">
              <span>Subtotal:</span>
              <span>${currencySymbol} ${subtotal.toFixed(2)}</span>
            </div>
            ${orderData.orderType === 'delivery' ? `
              <div style="display: flex; justify-content: space-between; margin-bottom: 10px;">
                <span>Delivery Fee: ${deliveryFee === 0 ? '🎉 FREE!' : ''}</span>
                <span style="${deliveryFee === 0 ? 'color: #10b981; font-weight: bold;' : ''}">${deliveryFee === 0 ? 'FREE' : currencySymbol + ' ' + deliveryFee.toFixed(2)}</span>
              </div>
            ` : ''}
            ${orderData.discountAmount > 0 ? `
              <div style="display: flex; justify-content: space-between; margin-bottom: 10px; color: #10b981;">
                <span>Discount ${orderData.couponCode ? '(' + orderData.couponCode + ')' : ''}:</span>
                <span>-${currencySymbol} ${orderData.discountAmount.toFixed(2)}</span>
              </div>
            ` : ''}
            <div style="display: flex; justify-content: space-between; font-size: 18px; font-weight: bold; color: #f97316; border-top: 1px solid #ddd; padding-top: 10px;">
              <span>Total:</span>
              <span>${currencySymbol} ${finalTotal.toFixed(2)}</span>
            </div>
          </div>

          <div style="background: #e7f3ff; border: 1px solid #b3d9ff; border-radius: 5px; padding: 15px; margin-top: 20px;">
            <h4 style="margin: 0 0 10px 0; color: #0066cc;">📞 Need Help?</h4>
            <p style="margin: 0; font-size: 14px;">Contact us at <a href="tel:${SITE_PHONE_E164}" style="color: #f97316;">${SITE_PHONE_DISPLAY}</a> for any questions about your order.</p>
          </div>

          <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd;">
            <p style="margin: 0; color: #666; font-size: 14px;">Thank you for choosing Motoclub!</p>
            <p style="margin: 5px 0 0 0; color: #666; font-size: 14px;">We'll contact you soon with updates about your order.</p>
          </div>
        </div>
      </body>
      </html>
    `

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: customerEmail,
      subject: `Order Confirmation ${orderNumber} - Motoclub`,
      html: emailHtml,
    }

    await transporter.sendMail(mailOptions)
    console.log('Order confirmation email sent successfully for order:', orderId)
  } catch (error) {
    console.error('Error sending order confirmation email:', error)
    // Don't throw error to avoid breaking order processing
  }
}

// Function to send admin notification email
async function sendAdminNotificationEmail(orderData: any, orderId: number, orderNumber: string) {
  try {
    const adminEmail = process.env.ORDER_ALERT_MAIL || SITE_CONTACT_EMAIL

    if (!adminEmail) {
      console.error('ORDER_ALERT_MAIL environment variable not configured')
      return
    }
    const currency = orderData.currency || 'AED'
    const currencySymbol = currency === 'AED' ? 'AED ' : '₹'
    const countryFlag = currency === 'AED' ? '🇦🇪' : '🇮🇳'
    const countryName = currency === 'AED' ? 'UAE' : 'India'

    // Calculate correct subtotal from items
    let subtotal = 0
    orderData.items.forEach((item: any) => {
      const itemPrice = parseFloat(item.unitPrice) || 0
      subtotal += itemPrice * item.quantity
    })

    // Calculate delivery fee based on subtotal and currency
    const deliveryFee = orderData.orderType === 'delivery' ?
      (currency === 'AED' ?
        (subtotal >= 200 ? 0 : (subtotal >= 50 ? 10 : 20)) :
        (subtotal >= 3000 ? 0 : 70)
      ) : 0

    // Calculate final total with proper discount handling
    const discountAmount = orderData.discountAmount || 0
    const finalTotal = subtotal + deliveryFee - discountAmount

    // Create compact order items HTML
    let itemsHtml = ''
    orderData.items.forEach((item: any, index: number) => {
      const itemPrice = parseFloat(item.unitPrice) || 0
      const itemTotal = itemPrice * item.quantity
      const imageUrl = item.productImageUrl || 'https://via.placeholder.com/40x40?text=No+Image'

      itemsHtml += `
        <tr style="border-bottom: 1px solid #e5e7eb;">
          <td style="padding: 6px; text-align: center;">
            <img src="${imageUrl}" alt="${item.menuItemName}" style="width: 30px; height: 30px; object-fit: cover; border-radius: 4px; border: 1px solid #d1d5db;">
          </td>
          <td style="padding: 6px;">
            <div style="font-weight: 600; color: #1f2937; font-size: 11px;">${item.menuItemName}</div>
            ${item.variantName && item.variantName !== 'Default' ? `<div style="color: #6b7280; font-size: 10px; margin-top: 1px;">${item.variantName}</div>` : ''}
          </td>
          <td style="padding: 6px; text-align: center; font-weight: 600; color: #1f2937; font-size: 11px;">${item.quantity}</td>
          <td style="padding: 6px; text-align: right; font-weight: 600; color: #1f2937; font-size: 11px;">${currencySymbol}${itemPrice.toFixed(2)}</td>
          <td style="padding: 6px; text-align: right; font-weight: 700; color: #dc2626; font-size: 11px;">${currencySymbol}${itemTotal.toFixed(2)}</td>
        </tr>
      `
    })

    const emailHtml = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Order ${orderNumber}</title>
        <style>
          @media print {
            .no-print { display: none !important; }
            body { margin: 0; padding: 10px; background: white !important; }
            * { font-size: 11px !important; }
            h1 { font-size: 16px !important; }
            h2 { font-size: 14px !important; }
          }
        </style>
      </head>
      <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0 auto; padding: 15px; background: #f8fafc; color: #1e293b; font-size: 13px; line-height: 1.4; max-width: 580px; display: block;">
        
        <!-- Compact Header -->
        <div style="background: #dc2626; padding: 12px; border-radius: 6px; text-align: center; margin-bottom: 12px;">
          <h1 style="margin: 0; color: white; font-size: 18px; font-weight: 700;">🚨 NEW ORDER ALERT</h1>
          <div style="color: #fecaca; font-size: 14px; margin-top: 4px;">Order #${orderNumber} • ${currency}</div>
        </div>

        <!-- Customer & Order Info Combined -->
        <table style="width: 100%; margin-bottom: 12px; border-collapse: collapse;">
          <tr>
            <!-- Customer Details -->
            <td style="width: 48%; vertical-align: top; padding-right: 6px;">
              <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px;">
                <h2 style="margin: 0 0 8px 0; color: #374151; font-size: 14px; font-weight: 600;">👤 Customer</h2>
                <div style="font-size: 11px; line-height: 1.4;">
                  <div><strong>${orderData.customerName}</strong></div>
                  <div style="color: #dc2626; font-weight: 600;"><a href="tel:${orderData.customerPhone}" style="color: #dc2626; text-decoration: none;">${orderData.customerPhone}</a></div>
                  <div style="color: #6b7280;">${orderData.customerEmail || 'No email'}</div>
                </div>
              </div>
            </td>
            
            <!-- Order Details -->
            <td style="width: 48%; vertical-align: top; padding-left: 6px;">
              <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px;">
                <h2 style="margin: 0 0 8px 0; color: #374151; font-size: 14px; font-weight: 600;">📋 Order Info</h2>
                <div style="font-size: 11px; line-height: 1.4;">
                  <div><strong>Type:</strong> ${orderData.orderType.charAt(0).toUpperCase() + orderData.orderType.slice(1)}</div>
                  <div><strong>Payment:</strong> <span style="color: ${orderData.paymentMethod === 'upi' ? '#059669' : '#dc2626'};">${orderData.paymentMethod === 'upi' ? 'UPI PAID ✅' : 'COD'}</span></div>
                  <div><strong>Currency:</strong> ${currency}</div>
                </div>
              </div>
            </td>
          </tr>
        </table>

        ${orderData.deliveryAddress ? `
        <!-- Address -->
        <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 6px; padding: 10px; margin-bottom: 12px;">
          <div style="font-weight: 600; color: #92400e; font-size: 12px; margin-bottom: 4px;">📍 Delivery Address</div>
          <div style="color: #1f2937; font-size: 11px;">${orderData.deliveryAddress}</div>
        </div>
        ` : ''}

        <!-- Order Items -->
        <div style="background: white; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px; margin-bottom: 12px;">
          <h2 style="margin: 0 0 8px 0; color: #374151; font-size: 14px; font-weight: 600;">🛍️ Items</h2>
          <table style="width: 100%; border-collapse: collapse; font-size: 11px;">
            <thead>
              <tr style="background: #f3f4f6; border-bottom: 1px solid #d1d5db;">
                <th style="padding: 6px; text-align: center; font-weight: 600; width: 50px;">Image</th>
                <th style="padding: 6px; text-align: left; font-weight: 600;">Product</th>
                <th style="padding: 6px; text-align: center; font-weight: 600; width: 40px;">Qty</th>
                <th style="padding: 6px; text-align: right; font-weight: 600; width: 60px;">Price</th>
                <th style="padding: 6px; text-align: right; font-weight: 600; width: 60px;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${itemsHtml}
            </tbody>
          </table>
        </div>

        <!-- Order Summary & Actions Combined -->
        <table style="width: 100%; margin-bottom: 12px; border-collapse: collapse;">
          <tr>
            <!-- Order Summary -->
            <td style="width: 48%; vertical-align: top; padding-right: 6px;">
              <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px;">
                <h2 style="margin: 0 0 8px 0; color: #374151; font-size: 14px; font-weight: 600;">💰 Summary</h2>
                <div style="font-size: 11px; line-height: 1.4;">
                  <div style="margin-bottom: 4px;">
                    <span style="color: #6b7280;">Subtotal: </span>
                    <span style="font-weight: 600; color: #1f2937;">${currencySymbol}${subtotal.toFixed(2)}</span>
                  </div>
                  ${orderData.orderType === 'delivery' ? `
                  <div style="margin-bottom: 4px;">
                    <span style="color: #6b7280;">Delivery: </span>
                    <span style="color: ${deliveryFee === 0 ? '#10b981' : '#1f2937'}; font-weight: 600;">${deliveryFee === 0 ? 'FREE' : currencySymbol + deliveryFee.toFixed(2)}</span>
                  </div>
                  ` : ''}
                  ${orderData.discountAmount > 0 ? `
                  <div style="margin-bottom: 4px;">
                    <span style="color: #6b7280;">Discount${orderData.couponCode ? ' (' + orderData.couponCode + ')' : ''}: </span>
                    <span style="color: #10b981; font-weight: 600;">-${currencySymbol}${orderData.discountAmount.toFixed(2)}</span>
                  </div>
                  ` : ''}
                  <div style="padding-top: 6px; border-top: 1px solid #e5e7eb; font-size: 12px; font-weight: 700; color: #dc2626;">
                    <span>TOTAL: </span>
                    <span>${currencySymbol}${finalTotal.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            </td>
            
            <!-- Quick Actions -->
            <td class="no-print" style="width: 48%; vertical-align: top; padding-left: 6px;">
              <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 10px;">
                <h2 style="margin: 0 0 8px 0; color: #374151; font-size: 14px; font-weight: 600;">⚡ Actions</h2>
                <div style="display: flex; gap: 12px;">
                  <a href="tel:${orderData.customerPhone}" style="background: #10b981; color: white; padding: 8px 16px; border-radius: 4px; text-decoration: none; font-size: 11px; font-weight: 600; text-align: center;">📞 Call</a>
                  <a href="https://wa.me/${orderData.customerPhone.replace(/[^0-9]/g, '')}" style="background: #25d366; color: white; padding: 8px 16px; border-radius: 4px; text-decoration: none; font-size: 11px; font-weight: 600; text-align: center;">💬 WhatsApp</a>
                </div>
              </div>
            </td>
          </tr>
        </table>

        ${orderData.specialInstructions ? `
        <!-- Special Instructions -->
        <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 6px; padding: 10px; margin-bottom: 12px;">
          <div style="font-weight: 600; color: #92400e; font-size: 12px; margin-bottom: 4px;">📝 Special Instructions</div>
          <div style="color: #92400e; font-size: 11px;">${orderData.specialInstructions}</div>
        </div>
        ` : ''}

        <!-- Footer -->
        <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd;">
            <p style="margin: 0; color: #666; font-size: 14px;">This is an automated notification from Motoclub</p>
            <p style="margin: 5px 0 0 0; color: #666; font-size: 12px;">Order received on ${new Date().toLocaleString()}</p>
          </div>
      </body>
      </html>
    `

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: adminEmail,
      subject: `🚨 New Order ${orderNumber} - ${currencySymbol} ${finalTotal.toFixed(2)} (${orderData.customerName})`,
      html: emailHtml,
    }

    await transporter.sendMail(mailOptions)
    console.log('Admin notification email sent successfully to:', adminEmail)
  } catch (error) {
    console.error('Error sending admin notification email:', error)
    // Don't throw error to avoid breaking order processing
  }
}

async function getUserFromToken() {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get("auth-token")?.value

    if (!token) return null

    const { payload } = await jwtVerify(token, JWT_SECRET)
    return { userId: payload.userId as number, email: payload.email as string, isClerkUser: false }
  } catch {
    return null
  }
}

async function getAuthenticatedUser() {
  return await getUserFromToken()
}

let _ordersTableInitialized = false
async function ensureOrdersTableExists() {
  if (_ordersTableInitialized) return
  try {
    console.log('Starting database schema setup...')

    // Check if orders table already exists with correct schema
    const tableExists = await sql`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'orders'
      )
    `

    if (!tableExists[0].exists) {
      // Create the orders table from scratch
      await sql`
        CREATE TABLE orders (
          id SERIAL PRIMARY KEY,
          order_number VARCHAR(50) UNIQUE NOT NULL DEFAULT '',
          user_id TEXT,
          clerk_user_id TEXT,
          customer_name VARCHAR(255) NOT NULL,
          customer_email VARCHAR(255),
          customer_phone VARCHAR(20) NOT NULL,
          order_type VARCHAR(20) DEFAULT 'delivery',
          payment_method VARCHAR(20) DEFAULT 'cod',
          payment_id VARCHAR(255),
          payment_status VARCHAR(20) DEFAULT 'pending',
          razorpay_order_id VARCHAR(255),
          razorpay_payment_id VARCHAR(255),
          razorpay_signature VARCHAR(255),
          table_number INTEGER,
          delivery_address TEXT,
          subtotal DECIMAL(10,2) DEFAULT 0,
          delivery_fee DECIMAL(10,2) DEFAULT 0,
          tax_amount DECIMAL(10,2) DEFAULT 0,
          discount_amount DECIMAL(10,2) DEFAULT 0,
          total_amount DECIMAL(10,2) NOT NULL,
          final_total DECIMAL(10,2) NOT NULL,
          coupon_code VARCHAR(50),
          currency VARCHAR(3) DEFAULT 'AED',
          special_instructions TEXT,
          status VARCHAR(20) DEFAULT 'pending',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `
      console.log('Orders table created successfully')
    } else {
      // Add missing columns to existing table if needed
      const columnsToAdd = [
        { name: 'order_number', definition: 'VARCHAR(50) UNIQUE NOT NULL DEFAULT \'\'', check: 'order_number' },
        { name: 'user_id', definition: 'TEXT', check: 'user_id' },
        { name: 'clerk_user_id', definition: 'TEXT', check: 'clerk_user_id' },
        { name: 'payment_method', definition: 'VARCHAR(20) DEFAULT \'cod\'', check: 'payment_method' },
        { name: 'payment_id', definition: 'VARCHAR(255)', check: 'payment_id' },
        { name: 'payment_status', definition: 'VARCHAR(20) DEFAULT \'pending\'', check: 'payment_status' },
        { name: 'subtotal', definition: 'DECIMAL(10,2) DEFAULT 0', check: 'subtotal' },
        { name: 'delivery_fee', definition: 'DECIMAL(10,2) DEFAULT 0', check: 'delivery_fee' },
        { name: 'tax_amount', definition: 'DECIMAL(10,2) DEFAULT 0', check: 'tax_amount' },
        { name: 'discount_amount', definition: 'DECIMAL(10,2) DEFAULT 0', check: 'discount_amount' },
        { name: 'coupon_code', definition: 'VARCHAR(50)', check: 'coupon_code' },
        { name: 'currency', definition: 'VARCHAR(3) DEFAULT \'AED\'', check: 'currency' },
        { name: 'tracking_url', definition: 'TEXT', check: 'tracking_url' },
        { name: 'tracking_id', definition: 'VARCHAR(100)', check: 'tracking_id' },
        { name: 'razorpay_order_id', definition: 'VARCHAR(255)', check: 'razorpay_order_id' },
        { name: 'razorpay_payment_id', definition: 'VARCHAR(255)', check: 'razorpay_payment_id' },
        { name: 'razorpay_signature', definition: 'VARCHAR(255)', check: 'razorpay_signature' }
      ]

      for (const column of columnsToAdd) {
        try {
          const columnExists = await sql`
            SELECT EXISTS (
              SELECT 1 FROM information_schema.columns 
              WHERE table_name = 'orders' AND column_name = ${column.check}
            )
          `

          if (!columnExists[0].exists) {
            await sql.unsafe(`ALTER TABLE orders ADD COLUMN ${column.name} ${column.definition}`)
            console.log(`Added column: ${column.name}`)
          }
        } catch (colError) {
          console.log(`Column ${column.name} might already exist:`, colError)
        }
      }

      console.log('Orders table schema updated successfully')
    }
    _ordersTableInitialized = true
  } catch (error) {
    console.error('Error setting up orders table:', error)
    throw error
  }
}

let _orderItemsTableInitialized = false
async function ensureOrderItemsTableExists() {
  if (_orderItemsTableInitialized) return
  try {
    // Check if order_items table exists
    const tableExists = await sql`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'order_items'
      )
    `

    if (!tableExists[0].exists) {
      await sql`
        CREATE TABLE order_items (
          id SERIAL PRIMARY KEY,
          order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          menu_item_id INTEGER,
          variant_id INTEGER,
          menu_item_name VARCHAR(255) NOT NULL,
          variant_name VARCHAR(255),
          quantity INTEGER NOT NULL,
          unit_price DECIMAL(10,2) NOT NULL,
          original_price DECIMAL(10,2),
          total_price DECIMAL(10,2) NOT NULL,
          currency VARCHAR(3) DEFAULT 'AED',
          special_requests TEXT,
          product_image_url TEXT,
          brand VARCHAR(100),
          model VARCHAR(100),
          color VARCHAR(50),
          storage_capacity VARCHAR(50),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `
      console.log('Order items table created successfully')
    } else {
      // Add missing columns to existing table if needed
      const columnsToAdd = [
        { name: 'variant_id', definition: 'INTEGER', check: 'variant_id' },
        { name: 'variant_name', definition: 'VARCHAR(255)', check: 'variant_name' },
        { name: 'original_price', definition: 'DECIMAL(10,2)', check: 'original_price' },
        { name: 'currency', definition: 'VARCHAR(3) DEFAULT \'AED\'', check: 'currency' },
        { name: 'product_image_url', definition: 'TEXT', check: 'product_image_url' },
        { name: 'brand', definition: 'VARCHAR(100)', check: 'brand' },
        { name: 'model', definition: 'VARCHAR(100)', check: 'model' },
        { name: 'color', definition: 'VARCHAR(50)', check: 'color' },
        { name: 'storage_capacity', definition: 'VARCHAR(50)', check: 'storage_capacity' }
      ]

      for (const column of columnsToAdd) {
        try {
          const columnExists = await sql`
            SELECT EXISTS (
              SELECT 1 FROM information_schema.columns 
              WHERE table_name = 'order_items' AND column_name = ${column.check}
            )
          `

          if (!columnExists[0].exists) {
            await sql.unsafe(`ALTER TABLE order_items ADD COLUMN ${column.name} ${column.definition}`)
            console.log(`Added column: ${column.name}`)
          }
        } catch (colError) {
          console.log(`Column ${column.name} might already exist:`, colError)
        }
      }
    }
    _orderItemsTableInitialized = true
  } catch (error) {
    console.error('Error creating order_items table:', error)
    throw error
  }
}

// Function to link user accounts by email
async function findLinkedUser(email: string, isClerkUser: boolean, userId: string | number) {
  try {
    if (isClerkUser) {
      // For Clerk user, find if there's a manual auth user with same email
      const manualUser = await sql`
        SELECT id FROM users WHERE email = ${email} LIMIT 1
      `
      return manualUser.length > 0 ? manualUser[0].id : null
    } else {
      // For manual user, find if there's a Clerk user with same email
      const clerkOrders = await sql`
        SELECT DISTINCT clerk_user_id FROM orders 
        WHERE customer_email = ${email} AND clerk_user_id IS NOT NULL 
        LIMIT 1
      `
      return clerkOrders.length > 0 ? clerkOrders[0].clerk_user_id : null
    }
  } catch (error) {
    console.error("Error finding linked user:", error)
    return null
  }
}

// Function to generate order number
type OrderQuery = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>

async function generateOrderNumber(txSql: OrderQuery): Promise<string> {
  try {
    // Get the highest existing order number to continue sequence
    const result = await txSql`
      SELECT order_number 
      FROM orders 
      WHERE order_number LIKE 'MC-%' 
      ORDER BY CAST(SUBSTRING(order_number FROM 5) AS INTEGER) DESC 
      LIMIT 1
    `

    let nextNumber = 10001

    if (result.length > 0 && result[0].order_number) {
      const lastNumber = parseInt(result[0].order_number.replace('MC-', ''))
      if (!isNaN(lastNumber)) {
        nextNumber = lastNumber + 1
      }
    }

    return `MC-${nextNumber}`
  } catch (error) {
    console.error('Error generating order number:', error)
    // A failed statement aborts the transaction, so do not continue with a fallback number.
    throw error
  }
}

// Helper function to get currency-specific pricing
function getCurrencySpecificPrice(item: any, currency: string) {
  if (currency === 'AED') {
    return {
      // If discount price exists, use it as the selling price, otherwise use regular price
      unitPrice: item.discount_aed && item.discount_aed > 0 ? item.discount_aed : (item.price_aed || item.price || 0),
      originalPrice: item.price_aed || item.price || 0,
      available: item.available_aed !== false
    }
  } else {
    return {
      // If discount price exists, use it as the selling price, otherwise use regular price
      unitPrice: item.discount_inr && item.discount_inr > 0 ? item.discount_inr : (item.price_inr || item.price || 0),
      originalPrice: item.price_inr || item.price || 0,
      available: item.available_inr !== false
    }
  }
}

export async function POST(request: Request) {
  try {
    const orderData = await request.json()
    const user = await getAuthenticatedUser()

    console.log('Processing order request:', {
      authenticated: !!user,
      item_count: Array.isArray(orderData?.items) ? orderData.items.length : 0,
      payment_method: typeof orderData?.paymentMethod === 'string' ? orderData.paymentMethod : null,
    })

    // Validate required fields
    if (!orderData.customerName || !orderData.customerPhone) {
      return NextResponse.json({ error: "Customer name and phone are required" }, { status: 400 })
    }

    if (!orderData.items || orderData.items.length === 0) {
      return NextResponse.json({ error: "Order must contain at least one item" }, { status: 400 })
    }

    // Ensure database tables exist with proper schema
    await ensureOrdersTableExists()
    await ensureOrderItemsTableExists()

    // Stock availability validation
    for (const item of orderData.items) {
      const variantId = item.variantId || item.variant_id
      const menuItemId = item.menuItemId || item.menu_item_id || item.id

      let availableStock = 999
      if (variantId) {
        const vRes = await sql.query(`
          SELECT (
            CASE 
              WHEN EXISTS (
                SELECT 1 FROM product_batches pb 
                JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id 
                WHERE pb.product_variant_id = $1
              ) THEN (
                SELECT COALESCE(SUM(GREATEST(0, pbds.stock))::int, 0)
                FROM product_batches pb 
                JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id 
                WHERE pb.product_variant_id = $1
              )
              WHEN EXISTS (
                SELECT 1 FROM product_batches pb 
                WHERE pb.product_variant_id = $1
              ) THEN (
                SELECT COALESCE(SUM(GREATEST(0, pb.remaining_quantity))::int, 0)
                FROM product_batches pb 
                WHERE pb.product_variant_id = $1
              )
              ELSE (
                SELECT COALESCE(SUM(GREATEST(0, pds.stock))::int, 0)
                FROM product_device_stock pds 
                WHERE pds.product_id = (SELECT product_id FROM product_variants WHERE id = $1)
              )
            END
          )::int AS live_stock
        `, [variantId])
        availableStock = Number(vRes[0]?.live_stock ?? 0)
      } else if (menuItemId) {
        const pRes = await sql.query(`
          SELECT (
            CASE 
              WHEN EXISTS (
                SELECT 1 FROM product_batches pb 
                JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id 
                WHERE pb.product_id = $1 OR pb.product_variant_id IN (SELECT id FROM product_variants WHERE product_id = $1)
              ) THEN (
                SELECT COALESCE(SUM(GREATEST(0, pbds.stock))::int, 0)
                FROM product_batches pb 
                JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id 
                WHERE pb.product_id = $1 OR pb.product_variant_id IN (SELECT id FROM product_variants WHERE product_id = $1)
              )
              WHEN EXISTS (
                SELECT 1 FROM product_batches pb 
                WHERE pb.product_id = $1 OR pb.product_variant_id IN (SELECT id FROM product_variants WHERE product_id = $1)
              ) THEN (
                SELECT COALESCE(SUM(GREATEST(0, pb.remaining_quantity))::int, 0)
                FROM product_batches pb 
                WHERE pb.product_id = $1 OR pb.product_variant_id IN (SELECT id FROM product_variants WHERE product_id = $1)
              )
              ELSE (
                SELECT COALESCE(SUM(GREATEST(0, pds.stock))::int, 0)
                FROM product_device_stock pds 
                WHERE pds.product_id = $1
              )
            END
          )::int AS live_stock
        `, [menuItemId])
        availableStock = Number(pRes[0]?.live_stock ?? 0)
      }

      if (item.quantity > availableStock) {
        return NextResponse.json({
          error: `Cannot order ${item.quantity} of "${item.menuItemName || 'Item'}". Only ${availableStock} left in stock.`
        }, { status: 400 })
      }
    }

    // Server-side price calculation and validation.
    // Line prices, delivery fee, coupon discount and totals come from the database.
    let priced
    try {
      priced = await calculateCheckoutTotals(
        { ...orderData, deliveryState: orderData.deliveryState },
        user ? { userId: user.userId, email: user.email } : null
      )
    } catch (pricingError) {
      if (pricingError instanceof CheckoutPricingError) {
        return NextResponse.json({ error: pricingError.message }, { status: pricingError.status })
      }
      throw pricingError
    }

    const mismatch = findPriceMismatch(orderData, priced)
    if (mismatch) {
      return NextResponse.json({ error: PRICE_CHANGED_MESSAGE }, { status: 409 })
    }

    const subtotal = priced.subtotal
    const deliveryFee = priced.deliveryFee
    const taxAmount = priced.taxAmount
    const discountAmount = priced.discountAmount
    const totalAmount = priced.total
    const finalTotal = totalAmount

    // Check if Cash On Delivery is temporarily disabled
    if (orderData.paymentMethod === 'cod' && !IS_COD_ENABLED) {
      return NextResponse.json({
        error: "Cash On Delivery is temporarily unavailable. Please choose UPI / Online Payment."
      }, { status: 400 })
    }

    // For UPI payments require payment verification
    if (orderData.paymentMethod === 'upi' && !orderData.paymentId) {
      console.warn('UPI payment attempted without payment verification')
      return NextResponse.json({
        error: "Payment verification required for UPI orders. Please complete the payment process."
      }, { status: 400 })
    }

    // Determine payment status
    // For online payments, confirm with Razorpay that the payment belongs to the
    // referenced Razorpay order and that the paid amount equals the server total.
    // Only a verified online payment records a Razorpay payment id.
    const verifiedPaymentId: string | null =
      orderData.paymentMethod === 'upi'
        ? String(orderData.razorpayPaymentId || orderData.paymentId || "")
        : null

    if (orderData.paymentMethod === 'upi') {
      const paymentCheck = await verifyRazorpayPaymentForOrder({
        razorpayOrderId: orderData.razorpayOrderId,
        razorpayPaymentId: orderData.razorpayPaymentId || orderData.paymentId,
        razorpaySignature: orderData.razorpaySignature,
        expectedMinorAmount: toMinorUnits(finalTotal),
        currency: priced.currency,
      })
      if (!paymentCheck.ok) {
        return NextResponse.json({ error: paymentCheck.error }, { status: paymentCheck.status })
      }
    }

    // Only an online order whose payment passed the captured-payment check is marked paid.
    const paymentStatus = orderData.paymentMethod === 'upi' ? 'paid' : 'pending'

    console.log('Inserting order with calculated totals:', {
      subtotal,
      delivery_fee: deliveryFee,
      tax_amount: taxAmount,
      discount_amount: discountAmount,
      total_amount: totalAmount,
      final_total: finalTotal,
      payment_status: paymentStatus,
      payment_method: orderData.paymentMethod,
      has_payment_id: !!orderData.paymentId,
      currency: orderData.currency || 'AED'
    })

    const emailOrderData = {
      ...orderData,
      items: orderData.items.map((item: any, i: number) => ({ ...item, unitPrice: priced.lines[i].unitPrice })),
      discountAmount,
      totalAmount: finalTotal,
      originalAmount: subtotal + deliveryFee,
      currency: priced.currency,
    }

    // Insert order with ALL required columns including order_number and final_total
    // The payment lock, reuse check and inserts run on one connection in one transaction.
    const order = await withTransaction(async (client) => {
    const txSql = async (strings: TemplateStringsArray, ...values: unknown[]): Promise<any[]> => {
      let text = ""
      for (let i = 0; i < strings.length; i++) {
        text += strings[i]
        if (i < values.length) text += "$" + (i + 1)
      }
      return (await client.query(text, values)).rows
    }
    await client.query("SET LOCAL lock_timeout = '5s'")
    await client.query("SET LOCAL statement_timeout = '15s'")

    if (orderData.paymentMethod === 'upi') {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [verifiedPaymentId])
      const reused = await txSql`
        SELECT id FROM orders
        WHERE razorpay_payment_id = ${verifiedPaymentId} OR (payment_method = 'upi' AND payment_id = ${verifiedPaymentId})
        LIMIT 1
      `
      if (reused.length > 0) {
        throw new PaymentReuseError()
      }
    }
    let orderNumber = await generateOrderNumber(txSql)
    let order: any
    const maxOrderNumberAttempts = 10
    for (let attempt = 1; attempt <= maxOrderNumberAttempts; attempt++) {
    await client.query("SAVEPOINT order_number_insert")
    try {
    const [insertedOrder] = await txSql`
      INSERT INTO orders (
        order_number,
        user_id, clerk_user_id, customer_name, customer_email, customer_phone, 
        order_type, payment_method, payment_id, payment_status,
        razorpay_order_id, razorpay_payment_id, razorpay_signature,
        table_number, delivery_address, 
        subtotal, delivery_fee, tax_amount, discount_amount, 
        total_amount, final_total,
        coupon_code, currency, special_instructions, status
      ) VALUES (
        ${orderNumber},
        ${user?.isClerkUser ? null : user?.userId?.toString() || null},
        ${user?.isClerkUser ? user.userId : null},
        ${orderData.customerName}, 
        ${orderData.customerEmail || user?.email || null}, 
        ${orderData.customerPhone},
        ${orderData.orderType || "delivery"},
        ${orderData.paymentMethod || "cod"},
        ${orderData.paymentMethod === 'upi' ? verifiedPaymentId : (orderData.paymentId || null)},
        ${paymentStatus},
        ${orderData.razorpayOrderId || null},
        ${verifiedPaymentId},
        ${orderData.razorpaySignature || null},
        ${orderData.tableNumber || null}, 
        ${orderData.deliveryAddress || null},
        ${subtotal}, 
        ${deliveryFee}, 
        ${taxAmount},
        ${discountAmount},
        ${totalAmount},
        ${finalTotal},
        ${priced.coupon ? priced.coupon.code : null},
        ${orderData.currency || 'AED'},
        ${orderData.specialInstructions || null},
        'pending'
      ) RETURNING id, order_number
    `
        order = insertedOrder
        await client.query("RELEASE SAVEPOINT order_number_insert")
        break
    } catch (error) {
        if (!isOrderNumberUniqueViolation(error)) throw error
        await client.query("ROLLBACK TO SAVEPOINT order_number_insert")
        await client.query("RELEASE SAVEPOINT order_number_insert")
        if (attempt === maxOrderNumberAttempts) throw new OrderTransactionUnavailableError()
        orderNumber = await generateOrderNumber(txSql)
    }
    }

    console.log('Order inserted with ID:', order.id)

    // Insert order items with variant support
    for (let itemIndex = 0; itemIndex < orderData.items.length; itemIndex++) {
      const item = orderData.items[itemIndex]
      const pricedLine = priced.lines[itemIndex]
      // Parse variant information from item name if it contains ' - '
      const itemName = item.menuItemName || "Unknown Item"
      const variantName = item.variantName || null

      const unitPrice = pricedLine.unitPrice
      const totalPrice = pricedLine.lineTotal
      const originalPrice = pricedLine.originalPrice || unitPrice

      await txSql`
        INSERT INTO order_items (
          order_id, menu_item_id, variant_id, menu_item_name, variant_name,
          quantity, unit_price, original_price, total_price, currency,
          special_requests, product_image_url, brand, model, color, storage_capacity
        ) VALUES (
          ${order.id}, 
          ${item.menuItemId}, 
          ${pricedLine.variantId},
          ${itemName},
          ${variantName},
          ${item.quantity}, 
          ${unitPrice}, 
          ${originalPrice},
          ${totalPrice},
          ${orderData.currency || 'AED'},
          ${item.specialRequests || null},
          ${item.productImageUrl || null},
          ${item.brand || null},
          ${item.model || null},
          ${item.color || null},
          ${item.storageCapacity || null}
        )
      `

    }

    return order
    }).catch((error: unknown) => {
      const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
      if (code === "55P03" || code === "57014") throw new OrderTransactionUnavailableError()
      throw error
    })

    console.log('Order completed successfully')

    // Send order confirmation email and admin notification
    // ONLY send emails for successful payments or COD orders
    if (paymentStatus === 'paid' || orderData.paymentMethod === 'cod') {
      try {
        console.log(`Sending confirmation emails for ${orderData.paymentMethod} order with status: ${paymentStatus}`)
        await Promise.all([
          sendOrderConfirmationEmail(emailOrderData, order.id, order.order_number),
          sendAdminNotificationEmail(emailOrderData, order.id, order.order_number)
        ])
        // console.log('Confirmation emails sent successfully')
      } catch (emailError) {
        console.error('Email sending failed:', emailError)
        // Continue with order completion even if email fails
      }
    } else {
      console.log(`Skipping email notification for order with payment status: ${paymentStatus} and method: ${orderData.paymentMethod}`)
    }

    return NextResponse.json({
      success: true,
      orderId: order.id,
      orderNumber: order.order_number,
      totalAmount: finalTotal,
      paymentStatus,
      currency: priced.currency
    })
  } catch (error) {
    if (error instanceof OrderTransactionUnavailableError) {
      return NextResponse.json(
        { error: "The order could not be completed right now. Please try again shortly." },
        { status: 503, headers: { "Retry-After": "5" } }
      )
    }
    if (error instanceof PaymentReuseError || isPaymentIdUniqueViolation(error)) {
      return NextResponse.json({ error: "This payment has already been used for an order" }, { status: 409 })
    }
    console.error("Error creating order:", error)
    return NextResponse.json({
      error: "Failed to create order",
    }, { status: 500 })
  }
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser()

    // If no authenticated user, return unauthorized
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    console.log("Authenticated user:", { ...user })

    // Ensure database tables exist with proper schema
    await ensureOrdersTableExists()
    await ensureOrderItemsTableExists()

    // Find linked user
    const linkedUserId = await findLinkedUser(user.email, user.isClerkUser, user.userId)
    console.log("Linked user ID:", linkedUserId)

    // Get orders for the authenticated user (by user_id or customer_email)
    const userIdStr = user.userId.toString()
    const userEmailStr = user.email || ''

    const orders = await sql`
      SELECT 
        o.*,
        COALESCE(
          json_agg(
            CASE WHEN oi.id IS NOT NULL THEN
              json_build_object(
                'id', oi.id,
                'menu_item_id', oi.menu_item_id,
                'variant_id', oi.variant_id,
                'menu_item_name', oi.menu_item_name,
                'variant_name', oi.variant_name,
                'quantity', oi.quantity,
                'unit_price', oi.unit_price,
                'original_price', oi.original_price,
                'total_price', oi.total_price,
                'currency', oi.currency,
                'special_requests', oi.special_requests,
                'product_image_url', oi.product_image_url,
                'brand', oi.brand,
                'model', oi.model,
                'color', oi.color,
                'storage_capacity', oi.storage_capacity
              )
            END ORDER BY oi.id
          ) FILTER (WHERE oi.id IS NOT NULL), 
          '[]'::json
        ) as items
      FROM orders o
      LEFT JOIN order_items oi ON o.id = oi.order_id
      WHERE o.user_id = ${userIdStr} 
         OR o.customer_email = ${userEmailStr}
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT 50
    `

    console.log(`Found ${orders.length} orders for user ${user.email}`)

    // Clean up the orders data to ensure proper structure
    const cleanOrders = orders.map(order => ({
      ...order,
      items: Array.isArray(order.items) ? order.items : []
    }))

    return NextResponse.json(cleanOrders)
  } catch (error) {
    console.error("Error fetching orders:", error)
    return NextResponse.json({ error: "Failed to fetch orders" }, { status: 500 })
  }
}
class PaymentReuseError extends Error {}
class OrderTransactionUnavailableError extends Error {}

function isOrderNumberUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const e = error as { code?: unknown; constraint?: unknown; table?: unknown; detail?: unknown }
  if (e.code !== "23505") return false
  if (e.constraint === "orders_order_number_key") return true
  // Older databases may use a different name for the unique index on this column.
  return e.table === "orders" && typeof e.detail === "string" && e.detail.startsWith("Key (order_number)=(")
}

/** Unique violation on the orders razorpay_payment_id index (scripts/021-orders-razorpay-payment-unique.sql). */
function isPaymentIdUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const e = error as { code?: unknown; constraint?: unknown }
  return e.code === "23505" && typeof e.constraint === "string" && e.constraint.includes("razorpay_payment_id")
}
