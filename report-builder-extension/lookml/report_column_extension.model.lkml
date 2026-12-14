connection: "default_bigquery_connection"

include: "/views/*.view.lkml"
include: "/*.dashboard.lookml"

explore: order_items {
  label: "Order Items"
  description: "E-commerce order line items joined with products and customers from BigQuery public thelook_ecommerce dataset."

  join: products {
    type: left_outer
    relationship: many_to_one
    sql_on: ${order_items.product_id} = ${products.id} ;;
  }

  join: users {
    type: left_outer
    relationship: many_to_one
    sql_on: ${order_items.user_id} = ${users.id} ;;
  }
}
