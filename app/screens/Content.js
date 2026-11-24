import React from "react";
import { View, StyleSheet } from "react-native";

// style：呼叫端可加 flex:1 等版面設定。內含可捲動清單的頁面必須讓 Content 撐滿剩餘高度，
// 否則清單高度跟著內容長、超出螢幕底部，最後一排捲不進畫面（1104 審稿：書櫃書名被切）。
function Content({ children, style }) {
  return <View style={[styles.container, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 0,
    padding: 15,
  },
});

export default Content;
