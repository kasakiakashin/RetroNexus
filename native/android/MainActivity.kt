package com.retronexus.launcher

import android.os.Bundle
import com.getcapacitor.BridgeActivity
import com.retronexus.launcher.plugins.EmulatorBridgePlugin

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(EmulatorBridgePlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
