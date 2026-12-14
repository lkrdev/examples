view: order_items {
  sql_table_name: `bigquery-public-data.thelook_ecommerce.order_items` ;;

  dimension: id {
    primary_key: yes
    hidden: yes
    type: number
    sql: ${TABLE}.id ;;
  }

  dimension: order_id {
    type: number
    description: "Unique identifier of the parent customer order."
    sql: ${TABLE}.order_id ;;
  }

  dimension: user_id {
    hidden: yes
    type: number
    sql: ${TABLE}.user_id ;;
  }

  dimension: product_id {
    hidden: yes
    type: number
    sql: ${TABLE}.product_id ;;
  }

  dimension: status {
    type: string
    description: "Fulfillment status of the line item (Complete, Processing, Shipped, Cancelled, or Returned)."
    sql: ${TABLE}.status ;;
  }

  dimension_group: created {
    type: time
    timeframes: [date, week, month, quarter, year]
    datatype: timestamp
    description: "Timestamp when the order item was created."
    sql: ${TABLE}.created_at ;;
  }

  dimension: sale_price {
    type: number
    value_format_name: usd
    description: "Actual unit selling price paid by the customer."
    sql: ${TABLE}.sale_price ;;
  }

  measure: count {
    type: count
    label: "Item Count"
    description: "Total number of order line items."
  }

  measure: order_count {
    type: count_distinct
    label: "Order Count"
    description: "Distinct count of customer orders."
    sql: ${order_id} ;;
  }

  measure: total_sale_price {
    type: sum
    label: "Total Revenue"
    value_format_name: usd
    description: "Gross revenue summed across all order items."
    sql: ${sale_price} ;;
  }

  measure: average_sale_price {
    type: average
    label: "Average Sale Price"
    value_format_name: usd
    description: "Mean selling price per line item."
    sql: ${sale_price} ;;
  }

  measure: min_sale_price {
    type: min
    label: "Min Sale Price"
    value_format_name: usd
    description: "Lowest item selling price in the selection."
    sql: ${sale_price} ;;
  }

  measure: max_sale_price {
    type: max
    label: "Max Sale Price"
    value_format_name: usd
    description: "Highest item selling price in the selection."
    sql: ${sale_price} ;;
  }

  measure: total_gross_margin {
    type: sum
    label: "Total Gross Margin"
    value_format_name: usd
    description: "Total gross margin computed as sale price minus product cost."
    sql: ${sale_price} - ${products.cost} ;;
  }

  measure: completed_revenue {
    type: sum
    label: "Completed Revenue"
    value_format_name: usd
    description: "Total revenue from line items with Complete status."
    filters: [status: "Complete"]
    sql: ${sale_price} ;;
  }

  measure: returned_item_count {
    type: count
    label: "Returned Item Count"
    description: "Number of line items marked as Returned."
    filters: [status: "Returned"]
  }

  measure: return_rate {
    type: number
    label: "Return Rate"
    value_format_name: percent_1
    description: "Share of order items returned (Returned Item Count / Item Count)."
    sql: SAFE_DIVIDE(${returned_item_count}, ${count}) ;;
  }
}
